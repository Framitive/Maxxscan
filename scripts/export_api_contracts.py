"""Export the canonical v1 contract from runtime Pydantic and FastAPI types."""
import json
from pathlib import Path

from apps.api.models import ScanReport
from apps.api.service import create_app

def schema_documents():
    return {
        "openapi.v1.json": create_app().openapi(),
        "scan-report.v1.schema.json": {"$schema":"https://json-schema.org/draft/2020-12/schema", **ScanReport.model_json_schema()},
    }

def main():
    root = Path(__file__).resolve().parents[1]
    for name, document in schema_documents().items():
        (root / "contracts" / name).write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8", newline="\n")

if __name__ == "__main__":
    main()
