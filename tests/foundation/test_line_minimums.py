"""The browser and editor extensions keep their vitest line minimums, and the gates run them with coverage."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
CHECK_ALL = REPO_ROOT / "scripts" / "dev" / "check-all.sh"
EXTENSION_CONFIG = REPO_ROOT / "extension" / "vitest.config.mts"
EDITOR_CONFIG = REPO_ROOT / "editor" / "vitest.config.ts"

LINES_THRESHOLD = re.compile(r"thresholds:\s*\{\s*lines:\s*(\d+)\s*\}")
# check-all picks the coverage script in its case arm: the unit and merge modes run plain test,
# the final and full modes and every other mode (py, ext, editor, browser) run test:cov.
COVERAGE_SCRIPT_ARM = re.compile(
    r"unit\|merge\)[^\n]*JS_TEST_SCRIPT=test\s*;;\s*\n\s*final\|full\)[^\n]*JS_TEST_SCRIPT=test:cov\s*;;"
    r"\s*\n\s*\*\)[^\n]*JS_TEST_SCRIPT=test:cov"
)


def _lines_minimum(config: Path) -> int:
    match = LINES_THRESHOLD.search(config.read_text(encoding="utf-8"))
    assert match is not None, f"{config.name} sets no coverage thresholds.lines"
    return int(match.group(1))


@pytest.mark.parametrize(
    ("config", "minimum"),
    [(EXTENSION_CONFIG, 90), (EDITOR_CONFIG, 85)],
    ids=["extension", "editor"],
)
def test_line_minimum_is_pinned(config: Path, minimum: int) -> None:
    assert _lines_minimum(config) == minimum


def test_final_and_full_gates_run_test_cov() -> None:
    assert COVERAGE_SCRIPT_ARM.search(CHECK_ALL.read_text(encoding="utf-8")) is not None
