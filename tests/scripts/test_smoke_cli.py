"""Smoke case path and report line, from the command's side: case loading, shape checks, excerpt, line.

Loads scripts/smoke/smoke_core.py as the command does. No network, no server key: the case
replies come from a fake completer that records its calls.
"""

from __future__ import annotations

import importlib.util
import sys
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

REPO_ROOT = Path(__file__).parents[2]
WORKER_DIR = REPO_ROOT / "worker"
# tests/worker/conftest.py puts worker/ on sys.path only for its own folder; restore it after import.
_SAVED_PATH = list(sys.path)
sys.path.insert(0, str(WORKER_DIR))
try:
    from kata_worker.handlers.course import COURSE_SYSTEM_PROMPT
finally:
    sys.path[:] = _SAVED_PATH

SMOKE_PATH = REPO_ROOT / "scripts" / "smoke" / "smoke_core.py"
MODULE_NAME = "smoke_core_from_cli_tests"
EXPECTED_IDS = ["explain", "summary", "generate_course"]


@pytest.fixture
def smoke(monkeypatch: pytest.MonkeyPatch) -> Iterator[ModuleType]:
    """Load scripts/smoke/smoke_core.py as a module; sys.modules is restored by monkeypatch."""
    spec = importlib.util.spec_from_file_location(MODULE_NAME, SMOKE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, MODULE_NAME, module)
    spec.loader.exec_module(module)
    yield module


class FakeComplete:
    """A Completer that answers every case with a fixed text."""

    def __init__(self, text: str) -> None:
        self.text = text

    def __call__(self, system: str, user: str) -> str:
        return self.text


def _case(smoke: ModuleType, case_id: str) -> Any:
    return next(case for case in smoke.load_cases() if case.id == case_id)


def test_load_cases_lists_three_cases_with_inputs(smoke: ModuleType) -> None:
    cases = smoke.load_cases()
    assert [case.id for case in cases] == EXPECTED_IDS
    for case in cases:
        assert case.input_path.is_file(), case.input_path
    assert _case(smoke, "generate_course").system == COURSE_SYSTEM_PROMPT


def test_run_case_json_shape_checks(smoke: ModuleType) -> None:
    cases = (
        ("generate_course", "ITEM: 7 | What is TCP? | A transport protocol.", True),
        (
            "generate_course",
            "ITEM: 7 | What is TCP? | A transport protocol.\nITEM: x | bad | row",
            True,
        ),
        ("generate_course", "ITEM: x | bad | row", False),
        ("generate_course", "not json", False),
        ("generate_course", "", False),
        ("generate_course", "```\nITEM: 7 | What is TCP? | A transport protocol.\n```", True),
    )
    for case_id, reply, expected in cases:
        result = smoke.run_case(_case(smoke, case_id), FakeComplete(reply))
        assert result.passed is expected, (case_id, reply)


def test_excerpt_is_capped_at_200_characters(smoke: ModuleType) -> None:
    result = smoke.run_case(_case(smoke, "explain"), FakeComplete("w" * 500))
    assert len(result.excerpt) == smoke.EXCERPT_CHARS == 200


def test_format_line_pins_the_report_format(smoke: ModuleType) -> None:
    result = smoke.CaseResult(
        case_id="explain",
        task_class="explain",
        passed=True,
        excerpt='say "hi"\nnext',
    )
    assert smoke.format_line(result) == ('explain PASS class=explain excerpt="say \\"hi\\"\\nnext"')
