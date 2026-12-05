from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

ScanStatus = Literal["queued", "running", "complete", "partial", "failed"]
EngineStatus = Literal["queued", "running", "complete", "failed", "timeout", "not_run"]
FindingStatus = Literal["pass", "warn", "fail", "unknown", "not_applicable"]
Severity = Literal["critical", "high", "medium", "low", "info", "unknown"]

class ScanInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    url: str = Field(min_length=1, max_length=2048)

class ScanAccepted(BaseModel):
    scanId: str
    accessToken: str
    status: Literal["queued"] = "queued"

class ScoreScale(BaseModel):
    min: float
    max: float

class Category(BaseModel):
    id: str
    title: str
    score: float | None
    scoreScale: ScoreScale | None
    grade: str | None

class Source(BaseModel):
    engine: str
    ruleId: str
    engineVersion: str
    engineCommit: str

class Finding(BaseModel):
    id: str
    category: str
    severity: Severity
    status: FindingStatus
    title: str
    evidence: dict[str, Any]
    recommendation: str | None
    url: str
    source: Source

class ScanError(BaseModel):
    code: str
    message: str
    engine: str | None = None

class ErrorResponse(BaseModel):
    error: ScanError

class Coverage(BaseModel):
    scope: Literal["single-url"] = "single-url"
    measuredFindings: int = 0
    unknownFindings: int = 0
    optional: dict[str, Literal["not_run"]] = Field(default_factory=dict)

class EngineReport(BaseModel):
    engine: str
    label: str
    engineVersion: str
    engineCommit: str
    status: EngineStatus = "queued"
    elapsedMs: int | None = None
    score: float | None = None
    scoreScale: ScoreScale | None = None
    grade: str | None = None
    resolvedUrl: str | None = None
    categories: list[Category] = Field(default_factory=list)
    coverage: Coverage = Field(default_factory=Coverage)
    findings: list[Finding] = Field(default_factory=list)
    errors: list[ScanError] = Field(default_factory=list)

class ScanReport(BaseModel):
    schemaVersion: Literal["1.0"] = "1.0"
    scanId: str
    requestedUrl: str
    resolvedUrl: str | None = None
    createdAt: datetime
    completedAt: datetime | None = None
    status: ScanStatus = "queued"
    engines: dict[str, EngineReport]
    errors: list[ScanError] = Field(default_factory=list)
