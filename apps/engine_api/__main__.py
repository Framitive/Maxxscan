import argparse
import asyncio
import json
import os
import sys
import tempfile
import time
from contextlib import asynccontextmanager, suppress
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from .address import AddressDenied, normalize_url
from .request_limit import BoundedJson

ROOT = Path(__file__).resolve().parents[2]
SERVICE_DIR = Path(__file__).resolve().parent
OPEN_SEO_RUNTIME = ROOT / ".runtime" / "open-seo"
DEFAULT_PORTS = {"open-seo": 8411, "geo-optimizer": 8412}
MAX_IN_FLIGHT = 2
MAX_WORKER_OUTPUT = 4 * 1024 * 1024
SAFE_ENV_NAMES = {
    "SYSTEMROOT", "WINDIR", "PATH", "PATHEXT", "COMSPEC", "TEMP", "TMP",
    "TMPDIR", "LANG", "LC_ALL",
}
METADATA = {
    "open-seo": {
        "name": "open-seo",
        "version": "0.3.0",
        "upstreamCommit": "cc7b9e6f85c613c146d45d63486d246d8497e620",
    },
    "geo-optimizer": {
        "name": "geo-optimizer",
        "version": "4.30.4",
        "upstreamCommit": "4f428174fc078ac4eb0a73fcccf08a612dd29e63",
    },
}
COVERAGE = {
    "open-seo": {"scope": "single-url", "optional": {"pageSpeedInsights": "not_run"}},
    "geo-optimizer": {"scope": "single-url", "optional": {"modelCitationSamples": "not_run"}},
}
ERRORS = {
    "invalid_request": (400, "Provide one public URL and a valid budget."),
    "unsafe_target": (400, "The target is outside the public HTTP(S) address policy."),
    "target_unreachable": (422, "The target could not be reached."),
    "audit_failed": (422, "The engine could not complete this audit."),
    "not_ready": (503, "The engine is unavailable."),
    "busy": (503, "The engine has no available audit slots."),
    "timeout": (504, "The audit exceeded its deadline."),
    "invalid_engine_reply": (502, "The engine returned an invalid result."),
}

class AuditInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    url: str = Field(min_length=1, max_length=2048)
    budgetMs: int = Field(default=45000, ge=100, le=60000)

class ClientDisconnected(Exception):
    pass

def engine_command(engine):
    if engine == "open-seo":
        return ["node", "--import", "tsx", str(SERVICE_DIR / "open_seo_worker.mjs")]
    return [sys.executable, "-E", "-s", str(SERVICE_DIR / "geo_worker.py")]

def child_environment(isolated):
    return {
        **{k: v for k, v in os.environ.items() if k.upper() in SAFE_ENV_NAMES},
        "OPENSEO_ALLOW_PRIVATE": "false",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUTF8": "1",
        "USERPROFILE": isolated,
        "APPDATA": isolated,
        "LOCALAPPDATA": isolated,
        "XDG_CONFIG_HOME": isolated,
        "XDG_CACHE_HOME": isolated,
    }

async def monitor_disconnect(request):
    while not await request.is_disconnected():
        await asyncio.sleep(0.05)

def decode_worker_reply(stdout):
    if not stdout or len(stdout) > MAX_WORKER_OUTPUT:
        return None
    try:
        reply = json.loads(stdout)
    except (UnicodeDecodeError, ValueError):
        return None
    return reply if isinstance(reply, dict) else None

async def collect_worker(child, input_data):
    try:
        if input_data:
            child.stdin.write(input_data)
            await child.stdin.drain()
    except (BrokenPipeError, ConnectionResetError):
        pass
    finally:
        child.stdin.close()
    output = bytearray()
    while chunk := await child.stdout.read(65536):
        if len(output) + len(chunk) > MAX_WORKER_OUTPUT:
            with suppress(ProcessLookupError):
                child.kill()
            while await child.stdout.read(65536):
                pass
            await child.wait()
            return b""
        output.extend(chunk)
    await child.wait()
    return bytes(output)

async def run_worker(engine, payload=None, timeout=12, request=None):
    command = engine_command(engine)
    if payload is None:
        command.append("--health")
    with tempfile.TemporaryDirectory(prefix="maxxscan-audit-") as isolated:
        working_dir = OPEN_SEO_RUNTIME if engine == "open-seo" else isolated
        child = await asyncio.create_subprocess_exec(
            *command, cwd=working_dir, env=child_environment(isolated),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        input_data = json.dumps(payload).encode() if payload is not None else b""
        finished = asyncio.create_task(collect_worker(child, input_data))
        disconnected = asyncio.create_task(monitor_disconnect(request)) if request else None
        waiting = {finished, disconnected} if disconnected is not None else {finished}
        try:
            done, _ = await asyncio.wait(waiting, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
            if finished in done:
                stdout = finished.result()
                return decode_worker_reply(stdout) if child.returncode == 0 else None
            if disconnected in done:
                raise ClientDisconnected()
            raise TimeoutError()
        finally:
            if disconnected is not None:
                disconnected.cancel()
                with suppress(asyncio.CancelledError):
                    await disconnected
            if child.returncode is None:
                with suppress(ProcessLookupError):
                    child.kill()
            await asyncio.shield(finished)

def create_app(engine):
    metadata = METADATA[engine]
    ready = False
    in_flight = 0

    @asynccontextmanager
    async def lifespan(_app):
        nonlocal ready
        try:
            probe = await run_worker(engine)
            ready = bool(probe and probe.get("version") == metadata["version"])
        except (OSError, TimeoutError):
            ready = False
        health_file = os.environ.get("MAXXSCAN_HEALTH_FILE")
        if health_file and ready:
            Path(health_file).write_text("ready",encoding="ascii")
        yield

    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None, lifespan=lifespan)
    app.add_middleware(BoundedJson)

    def failure(code, duration=0):
        status, message = ERRORS[code]
        return JSONResponse({
            "engine": metadata,
            "status": "timeout" if code == "timeout" else "failed",
            "durationMs": duration,
            "coverage": COVERAGE[engine],
            "raw": None,
            "error": {"code": code, "message": message},
        }, status_code=status, headers={"Cache-Control": "no-store"})

    @app.exception_handler(RequestValidationError)
    async def rejected_request(_request, _exception):
        return failure("invalid_request")

    @app.get("/healthz")
    async def health():
        return ({"status": "ready", "engine": metadata} if ready else failure("not_ready"))

    @app.post("/internal/audit")
    async def run_audit(body: AuditInput, request: Request):
        nonlocal in_flight
        if not ready:
            return failure("not_ready")
        try:
            url = normalize_url(body.url)
        except AddressDenied:
            return failure("unsafe_target")
        if in_flight >= MAX_IN_FLIGHT:
            return failure("busy")
        started = time.monotonic()
        in_flight += 1
        try:
            reply = await run_worker(engine, {"url": url}, body.budgetMs / 1000, request)
        except TimeoutError:
            return failure("timeout", round((time.monotonic() - started) * 1000))
        except ClientDisconnected:
            return JSONResponse(status_code=499, content=None)
        except OSError:
            return failure("not_ready")
        finally:
            in_flight -= 1

        elapsed = round((time.monotonic() - started) * 1000)
        code = reply.get("errorCode") if reply else None
        if code in ("unsafe_target", "target_unreachable", "audit_failed"):
            return failure(code, elapsed)
        raw = reply.get("raw") if reply else None
        if not isinstance(raw, dict) or type(raw.get("score")) not in (int, float):
            return failure("invalid_engine_reply", elapsed)
        return JSONResponse({
            "engine": metadata, "status": "complete", "durationMs": elapsed,
            "coverage": COVERAGE[engine], "raw": raw, "error": None,
        }, headers={"Cache-Control": "no-store"})

    return app

def main():
    parser = argparse.ArgumentParser(description="Start one MAXXSCAN local engine adapter.")
    parser.add_argument("engine", choices=DEFAULT_PORTS)
    parser.add_argument("--port", type=int)
    options = parser.parse_args()
    uvicorn.run(
        create_app(options.engine),
        host="127.0.0.1", port=options.port or DEFAULT_PORTS[options.engine],
        access_log=False, proxy_headers=False, server_header=False,
    )

if __name__ == "__main__":
    main()
