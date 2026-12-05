"""Apply narrow defensive budget changes to the pinned OpenSEO runtime copy."""
from pathlib import Path
from sys import argv

source = Path(argv[1]) / "src/server/audit"
changes = {
    "http.ts": [("maxRedirects = 10,", "maxRedirects = 5,")],
    "gather.ts": [
        ("const MAX_RESOURCES = 80", "const MAX_RESOURCES = 40"),
        ("gunzipSync(res.body)", "gunzipSync(res.body, { maxOutputLength: 5 * 1024 * 1024 })"),
    ],
}
for name, replacements in changes.items():
    path = source / name
    body = path.read_text(encoding="utf-8")
    for old, new in replacements:
        if old in body:
            assert body.count(old) == 1
            body = body.replace(old,new)
        else:
            assert body.count(new) == 1, (name, old)
    path.write_text(body,encoding="utf-8",newline="\n")
