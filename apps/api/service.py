import asyncio
import hashlib
import hmac
import logging
import secrets
import time
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone

import httpx
from fastapi import FastAPI, Request, Security
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from apps.engine_api.__main__ import DEFAULT_PORTS, METADATA
from apps.engine_api.address import AddressDenied, normalize_url
from apps.engine_api.request_limit import BoundedJson

from .mapping import empty_report, failure, normalize_report
from .models import ErrorResponse, ScanAccepted, ScanError, ScanInput, ScanReport

LOGGER = logging.getLogger("uvicorn.error")
TERMINAL = {"complete", "partial", "failed"}
ENGINE_ERROR_MESSAGES = {
    "unsafe_target": "The engine denied the target under its public address policy.",
    "target_unreachable": "The engine could not reach the target.",
    "audit_failed": "The engine could not complete this audit.",
    "not_ready": "The engine is unavailable.",
    "busy": "The engine is at capacity.",
    "timeout": "The engine exceeded its deadline.",
    "invalid_engine_reply": "The engine returned an invalid response.",
}

class Settings(BaseModel):
    concurrency: int = Field(default=2, ge=1, le=8)
    queue_size: int = Field(default=10, ge=1, le=100)
    max_reports: int = Field(default=128, ge=1, le=512)
    rate_per_minute: int = Field(default=5, ge=1, le=1000)
    ttl_seconds: float = Field(default=1800, gt=0, le=86400)
    engine_seconds: float = Field(default=45, ge=0.1, le=60)
    scan_seconds: float = Field(default=50, ge=0.1, le=90)

@dataclass
class Entry:
    report: ScanReport
    token_digest: bytes
    expires_at: float | None = None

def utc_now():
    return datetime.now(timezone.utc)

def elapsed_ms(started):
    return round((time.monotonic() - started) * 1000)

def error_response(code, message, status):
    return JSONResponse(ErrorResponse(error=ScanError(code=code, message=message)).model_dump(mode="json"),
                        status_code=status, headers={"Cache-Control":"no-store"})

class ScanService:
    def __init__(self, settings):
        self.config = settings
        self.entries = {}
        self.queue = asyncio.Queue(settings.queue_size)
        self.admissions = {}
        self.client = None

    def remove_expired(self):
        now = time.monotonic()
        for key, entry in list(self.entries.items()):
            if entry.expires_at is not None and entry.expires_at <= now:
                del self.entries[key]
        for key, admitted in list(self.admissions.items()):
            while admitted and admitted[0] <= now - 60:
                admitted.popleft()
            if not admitted:
                del self.admissions[key]

    async def clean(self):
        while True:
            await asyncio.sleep(min(1, self.config.ttl_seconds))
            self.remove_expired()

    def submit(self, url, peer):
        self.remove_expired()
        admitted = self.admissions.get(peer)
        if admitted is not None and len(admitted) >= self.config.rate_per_minute:
            return error_response("rate_limited", "Too many scans in the last minute.", 429)
        if self.queue.full() or len(self.entries) >= self.config.max_reports:
            return error_response("overloaded", "Scan capacity is temporarily full.", 503)
        handle, token = secrets.token_urlsafe(18), secrets.token_urlsafe(32)
        self.entries[handle] = Entry(ScanReport(
            scanId=handle, requestedUrl=url, createdAt=utc_now(),
            engines={engine: empty_report(engine) for engine in METADATA},
        ), hashlib.sha256(token.encode("ascii")).digest())
        if admitted is None:
            admitted = self.admissions[peer] = deque()
        admitted.append(time.monotonic())
        self.queue.put_nowait(handle)
        return ScanAccepted(scanId=handle, accessToken=token)

    def read(self, handle, token):
        self.remove_expired()
        entry = self.entries.get(handle)
        supplied = hashlib.sha256((token or "").encode("utf-8")).digest()
        if entry is None or not token or not hmac.compare_digest(supplied, entry.token_digest):
            return error_response("scan_not_found", "The scan was not found.", 404)
        return entry.report

    async def ready(self, engine):
        try:
            origin = f"http://127.0.0.1:{DEFAULT_PORTS[engine]}"
            response = await self.client.get(f"{origin}/healthz", timeout=2)
            return response.status_code == 200 and response.json().get("engine") == METADATA[engine]
        except (httpx.HTTPError, ValueError, AttributeError):
            return False

    async def engine_audit(self, report, engine):
        pending = report.engines[engine]
        started = time.monotonic()
        LOGGER.info("engine_start t=%s scan=%s engine=%s", utc_now().isoformat(), report.scanId, engine)
        try:
            async with asyncio.timeout(self.config.engine_seconds):
                origin = f"http://127.0.0.1:{DEFAULT_PORTS[engine]}"
                reply = await self.client.post(
                    f"{origin}/internal/audit", json={"url":report.requestedUrl,
                    "budgetMs":round(self.config.engine_seconds * 1000)}, timeout=None,
                )
            output = reply.json()
            if not isinstance(output, dict) or output.get("engine") != METADATA[engine]:
                raise ValueError("Engine identity mismatch.")
            if reply.status_code == 200 and output.get("status") == "complete":
                return normalize_report(engine, output, report.requestedUrl, elapsed_ms(started))
            error = output.get("error")
            code = error.get("code") if isinstance(error, dict) else None
            if code not in ENGINE_ERROR_MESSAGES:
                raise ValueError("Unknown error format.")
            return failure(pending, code, ENGINE_ERROR_MESSAGES[code], elapsed_ms(started),
                           "timeout" if code == "timeout" else "failed")
        except TimeoutError:
            return failure(pending, "timeout", ENGINE_ERROR_MESSAGES["timeout"], elapsed_ms(started), "timeout")
        except httpx.HTTPError:
            return failure(pending, "not_ready", ENGINE_ERROR_MESSAGES["not_ready"], elapsed_ms(started))
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
            return failure(pending, "invalid_engine_reply", ENGINE_ERROR_MESSAGES["invalid_engine_reply"], elapsed_ms(started))
        finally:
            LOGGER.info("engine_finish t=%s scan=%s engine=%s elapsedMs=%d",
                        utc_now().isoformat(), report.scanId, engine, elapsed_ms(started))

    async def run_scan(self, entry):
        report = entry.report
        started = time.monotonic()
        report.status = "running"
        for engine in report.engines.values():
            engine.status = "running"
        pending = {asyncio.create_task(self.engine_audit(report, engine)): engine for engine in report.engines}
        try:
            while pending:
                remaining = max(0, self.config.scan_seconds - (time.monotonic() - started))
                done, _ = await asyncio.wait(pending, timeout=remaining, return_when=asyncio.FIRST_COMPLETED)
                if not done:
                    break
                for task in done:
                    report.engines[pending.pop(task)] = task.result()
            for engine in pending.values():
                report.engines[engine] = failure(report.engines[engine], "scan_deadline",
                    "The scan exceeded its overall deadline.", elapsed_ms(started), "timeout")
        finally:
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
        completed = [item for item in report.engines.values() if item.status == "complete"]
        known_urls = {item.resolvedUrl for item in completed if item.resolvedUrl}
        report.resolvedUrl = next(iter(known_urls)) if len(known_urls) == 1 else None
        report.errors = [error for item in report.engines.values() for error in item.errors]
        report.status = "complete" if len(completed) == len(report.engines) else "partial" if completed else "failed"
        report.completedAt = utc_now()
        entry.expires_at = time.monotonic() + self.config.ttl_seconds

    async def consume(self):
        while True:
            handle = await self.queue.get()
            try:
                await self.run_scan(self.entries[handle])
            finally:
                self.queue.task_done()

def create_app(settings=None):
    service = ScanService(settings or Settings())

    @asynccontextmanager
    async def lifespan(_app):
        async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
            service.client = client
            tasks = [asyncio.create_task(service.clean())]
            tasks.extend(asyncio.create_task(service.consume()) for _ in range(service.config.concurrency))
            try:
                yield
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    app = FastAPI(title="MAXXSCAN Diagnostic API", version="1.0", openapi_url=None,
                  docs_url=None, redoc_url=None, lifespan=lifespan)
    app.add_middleware(BoundedJson)

    @app.exception_handler(RequestValidationError)
    async def invalid(_request, _exception):
        return error_response("invalid_request", "Provide a single URL in a JSON object.", 400)

    @app.get("/healthz")
    async def health():
        return {"status":"ok"}

    @app.get("/internal/readiness", include_in_schema=False)
    async def readiness():
        statuses = await asyncio.gather(*(service.ready(engine) for engine in METADATA))
        if not all(statuses):
            return error_response("engines_unavailable", "At least one engine is unavailable.", 503)
        return {"status":"ready"}

    @app.post("/api/v1/scans", status_code=202, response_model=ScanAccepted,
              responses={400:{"model":ErrorResponse},429:{"model":ErrorResponse},503:{"model":ErrorResponse}})
    async def submit(body: ScanInput, request: Request):
        try:
            url = normalize_url(body.url)
        except AddressDenied:
            return error_response("invalid_url", "Provide one absolute public HTTP(S) URL.", 400)
        result = service.submit(url, request.client.host if request.client else "local")
        if isinstance(result, JSONResponse):
            return result
        return JSONResponse(result.model_dump(mode="json"), status_code=202, headers={"Cache-Control":"no-store"})

    bearer = HTTPBearer(auto_error=False)

    @app.get("/api/v1/scans/{scan_id}", response_model=ScanReport, responses={404:{"model":ErrorResponse}})
    async def report(scan_id: str, access: HTTPAuthorizationCredentials | None = Security(bearer)):
        result = service.read(scan_id, access.credentials if access else None)
        if isinstance(result, JSONResponse):
            return result
        return JSONResponse(result.model_dump(mode="json"), headers={"Cache-Control":"no-store"})

    original_openapi = app.openapi

    def contract():
        document = original_openapi()
        for route in document["paths"].values():
            for operation in route.values():
                operation["responses"].pop("422", None)
        return document

    app.openapi = contract
    return app
