"""OpenAPI export: deterministic output, committed generated files kept in step, review routes listed."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from kata_core.api import openapi_export
from kata_core.api.openapi_markdown import BEGIN_MARKER, END_MARKER, replace_region, routes_table
from kata_core.api.openapi_typescript import typescript_text

REPO_ROOT = Path(__file__).resolve().parents[2]
COMMITTED_SCHEMA = REPO_ROOT / "docs" / "openapi.json"
COMMITTED_TYPESCRIPT = REPO_ROOT / "extension" / "src" / "generated" / "coreApi.ts"
COMMITTED_GUIDE = REPO_ROOT / "docs" / "api.md"
REGENERATE = "`python -m kata_core.api.openapi_export`"
STUB_GUIDE = f"# Guide\n\n## Route reference (generated)\n\n{BEGIN_MARKER}\n{END_MARKER}\n"


def _schema() -> dict:
    return json.loads(openapi_export.schema_text())


def test_schema_text_is_deterministic() -> None:
    assert openapi_export.schema_text() == openapi_export.schema_text()


def test_committed_openapi_matches_generated_text() -> None:
    committed = COMMITTED_SCHEMA.read_text(encoding="utf-8")
    assert committed == openapi_export.schema_text(), (
        f"docs/openapi.json is stale: regenerate with {REGENERATE}"
    )


def test_committed_typescript_matches_generated_text() -> None:
    committed = COMMITTED_TYPESCRIPT.read_text(encoding="utf-8")
    assert committed == typescript_text(_schema()), (
        f"extension/src/generated/coreApi.ts is stale: regenerate with {REGENERATE}"
    )


def test_committed_guide_region_matches_generated_table() -> None:
    guide = COMMITTED_GUIDE.read_text(encoding="utf-8")
    assert replace_region(guide, routes_table(_schema())) == guide, (
        f"docs/api.md route region is stale: regenerate with {REGENERATE}"
    )


def test_schema_lists_review_routes() -> None:
    paths = _schema()["paths"]
    assert "/v1/review/tree" in paths
    assert "/v1/review/concepts" in paths


def test_main_writes_all_three_files_under_given_root(tmp_path: Path) -> None:
    guide = tmp_path / "docs" / "api.md"
    guide.parent.mkdir()
    guide.write_text(STUB_GUIDE, encoding="utf-8")

    assert openapi_export.main([], root=tmp_path) == 0

    schema = _schema()
    assert (tmp_path / "docs" / "openapi.json").read_text(
        encoding="utf-8"
    ) == openapi_export.schema_text()
    typescript = tmp_path / "extension" / "src" / "generated" / "coreApi.ts"
    assert typescript.read_text(encoding="utf-8") == typescript_text(schema)
    assert guide.read_text(encoding="utf-8") == replace_region(STUB_GUIDE, routes_table(schema))


def test_main_writes_nothing_when_guide_marker_is_missing(tmp_path: Path) -> None:
    guide = tmp_path / "docs" / "api.md"
    guide.parent.mkdir()
    guide.write_text("# Guide\n", encoding="utf-8")

    with pytest.raises(ValueError, match="expected one"):
        openapi_export.main([], root=tmp_path)

    assert not (tmp_path / "docs" / "openapi.json").exists()
    assert not (tmp_path / "extension").exists()
    assert guide.read_text(encoding="utf-8") == "# Guide\n"


def test_main_with_arguments_prints_usage_and_writes_nothing(tmp_path: Path) -> None:
    assert openapi_export.main([str(tmp_path / "out.json")], root=tmp_path) == 2
    assert not (tmp_path / "out.json").exists()
    assert not (tmp_path / "docs").exists()
