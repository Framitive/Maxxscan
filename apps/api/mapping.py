import hashlib
import math
import re

from apps.engine_api.__main__ import METADATA

from .models import Category, Coverage, EngineReport, Finding, ScanError, ScoreScale, Source

LABELS = {"open-seo": "SEO", "geo-optimizer": "AI Search Readiness"}
OPTIONAL = {
    "open-seo": {"pageSpeedInsights": "not_run"},
    "geo-optimizer": {"modelCitationSamples": "not_run"},
}
OVERALL_SCALE = ScoreScale(min=0, max=100)
GEO_CATEGORIES = {
    "robots_txt": "robots", "llms_txt": "llms", "schema_jsonld": "schema", "meta_tags": "meta",
    "content": "content", "signals": "signals", "ai_discovery": "ai_discovery",
    "brand_entity": "brand_entity", "google_ai": "google_ai",
}
GEO_TITLES = {
    "robots_txt": "Robots.txt", "llms_txt": "LLMs.txt", "schema_jsonld": "JSON-LD structured data",
    "meta_tags": "Meta tags", "google_ai": "Google AI eligibility signals",
}
SEVERITIES = {"critical", "high", "medium", "low", "info"}

def empty_report(engine):
    identity = METADATA[engine]
    return EngineReport(
        engine=engine, label=LABELS[engine], engineVersion=identity["version"],
        engineCommit=identity["upstreamCommit"], coverage=Coverage(optional=OPTIONAL[engine]),
    )

def failure(report, code, message, elapsed_ms, status="failed"):
    return report.model_copy(update={
        "status": status, "elapsedMs": elapsed_ms,
        "errors": [ScanError(code=code, message=message, engine=report.engine)],
    })

def source(report, rule):
    return Source(engine=report.engine, ruleId=rule, engineVersion=report.engineVersion, engineCommit=report.engineCommit)

def numeric(value):
    return value if type(value) in (int, float) and math.isfinite(value) else None

def title(key):
    return GEO_TITLES.get(key, key.replace("_", " ").capitalize())

def map_open_seo(raw, report, url):
    resolved = raw.get("finalUrl")
    if isinstance(resolved, str):
        report.resolvedUrl = resolved
    report.grade = raw.get("grade")
    for item in raw["categories"]:
        report.categories.append(Category(
            id=item["id"], title=item["name"], score=numeric(item.get("score")),
            scoreScale=OVERALL_SCALE, grade=item.get("grade"),
        ))
    for check in raw["checks"]:
        rule = check["id"]
        state = check.get("status")
        priority = check.get("priority")
        evidence = {"upstreamStatus": state}
        for key in ("summary", "details", "weight"):
            if key in check:
                evidence[key] = check[key]
        report.findings.append(Finding(
            id=f"open-seo:{rule}", category=check["category"],
            severity=priority if priority in SEVERITIES else "unknown",
            status=state if state in ("pass", "warn", "fail", "not_applicable") else "unknown",
            title=check["title"], evidence=evidence,
            recommendation=check.get("recommendation"), url=report.resolvedUrl or url,
            source=source(report, rule),
        ))

def map_geo(raw, report, url):
    report.grade = raw.get("band")
    category_max = raw.get("score_max", {})
    for key, score in raw["score_breakdown"].items():
        maximum = numeric(category_max.get(key))
        report.categories.append(Category(
            id=key, title=title(key), score=numeric(score),
            scoreScale=ScoreScale(min=0, max=maximum) if maximum is not None and maximum > 0 else None,
            grade=None,
        ))
    for rule, check in raw["checks"].items():
        passed = check.get("passed")
        status = "pass" if passed is True else "fail" if passed is False else "unknown"
        report.findings.append(Finding(
            id=f"geo-optimizer:{rule}", category=GEO_CATEGORIES.get(rule, rule),
            severity="unknown", status=status, title=title(rule), evidence=dict(check),
            recommendation=check.get("recommendation"), url=raw.get("url") or url,
            source=source(report, rule),
        ))
    for index, recommendation in enumerate(raw.get("recommendations", [])):
        if isinstance(recommendation, str):
            digest = hashlib.sha256(recommendation.encode("utf-8")).hexdigest()[:24]
            report.findings.append(Finding(
                id=f"geo-optimizer:recommendations:{digest}", category="recommendations", severity="unknown",
                status="unknown", title="Engine recommendation", evidence={"listIndex": index},
                recommendation=recommendation, url=raw.get("url") or url, source=source(report, "recommendations"),
            ))

SENSITIVE_EVIDENCE_KEYS = {
    "access_token", "accesstoken", "authorization", "cookie", "set-cookie", "api_key",
    "password", "rawhtml", "raw_html", "rawbody", "raw_body",
}
SECRET_TEXT = re.compile(r"(?i)(\bBearer\s+)[-_.A-Za-z0-9]+|([?&](?:access_token|token|api_key|apikey|password|secret)=)[^&#\s]+")
FULL_HTML = re.compile(r"^\s*(?:<!DOCTYPE\s+html|<html(?:\s|>))",re.I)

def safe_evidence(value):
    if isinstance(value, dict):
        return {
            key:safe_evidence(item)
            for key,item in value.items() if key.lower() not in SENSITIVE_EVIDENCE_KEYS
        }
    if isinstance(value,list):
        return [safe_evidence(item) for item in value]
    if isinstance(value,str):
        if FULL_HTML.match(value):
            return "[Original HTML omitted]"
        return SECRET_TEXT.sub(lambda match: (match.group(1) or match.group(2)) + "[REDACTED]",value)
    return value

def normalize_report(engine, response, url, elapsed_ms):
    report = empty_report(engine)
    raw = response.get("raw")
    if not isinstance(raw, dict):
        raise ValueError("Missing native report.")
    score = numeric(raw.get("score"))
    if score is None or not 0 <= score <= 100 or raw.get("error"):
        raise ValueError("Invalid native score.")
    report.status = "complete"
    report.elapsedMs = elapsed_ms
    report.score = score
    report.scoreScale = OVERALL_SCALE
    if engine == "open-seo":
        map_open_seo(raw, report, url)
    else:
        map_geo(raw, report, url)
    for finding in report.findings:
        finding.evidence = safe_evidence(finding.evidence)
        finding.title = safe_evidence(finding.title)
        finding.recommendation = safe_evidence(finding.recommendation)
    report.coverage.measuredFindings = sum(row.status in ("pass", "warn", "fail") for row in report.findings)
    report.coverage.unknownFindings = sum(row.status == "unknown" for row in report.findings)
    return report
