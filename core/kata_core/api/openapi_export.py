"""OpenAPI export: one command writes the three files generated from the FastAPI app schema.

The dev regenerates them with `python -m kata_core.api.openapi_export` (no arguments):
- docs/openapi.json: the schema as sorted-key JSON text;
- extension/src/generated/coreApi.ts: the TypeScript types of the schema;
- the marked route region of docs/api.md: the route table.

tests/core/test_openapi_export.py fails when a committed file differs from this output.
"""

from __future__ import annotations

import json
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from kata_core.api.app import create_app
from kata_core.api.openapi_markdown import replace_region, routes_table
from kata_core.api.openapi_typescript import typescript_text
from kata_core.config import Config

# core/kata_core/api/openapi_export.py -> repo root is four parents up.
REPO_ROOT = Path(__file__).resolve().parents[3]
SCHEMA_PATH = Path("docs") / "openapi.json"
GUIDE_PATH = Path("docs") / "api.md"
TYPESCRIPT_PATH = Path("extension") / "src" / "generated" / "coreApi.ts"
USAGE = "usage: python -m kata_core.api.openapi_export (no arguments; writes the generated files)"


def _schema() -> dict[str, Any]:
    """Schema of the app as a dict; the routers read no config value when the schema is built."""
    app = create_app(Config(sections={}))
    return app.openapi()


def schema_json(schema: Mapping[str, Any]) -> str:
    """JSON text of `schema` with sorted keys and a trailing newline."""
    return json.dumps(schema, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def schema_text() -> str:
    """Schema of the app as JSON text with sorted keys; equal on every call.

    The schema needs no config value: routers only read cfg when a request runs.
    """
    return schema_json(_schema())


def render_files(root: Path) -> dict[Path, str]:
    """Text of every generated file under `root`, keyed by target path.

    Reads the guide under `root` and raises when it or its markers are missing, before any write.
    """
    schema = _schema()
    guide = (root / GUIDE_PATH).read_text(encoding="utf-8")
    return {
        root / SCHEMA_PATH: schema_json(schema),
        root / TYPESCRIPT_PATH: typescript_text(schema),
        root / GUIDE_PATH: replace_region(guide, routes_table(schema)),
    }


def main(argv: list[str], *, root: Path = REPO_ROOT) -> int:
    """Write the generated files under `root`; any argument prints usage and writes nothing."""
    if argv:
        print(USAGE, file=sys.stderr)
        return 2
    texts = render_files(root)
    for target, text in texts.items():
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        print(f"wrote {target}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
