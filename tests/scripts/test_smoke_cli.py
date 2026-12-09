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
    from kata_worker.handlers.syllabus import SYLLABUS_SYSTEM_PROMPT
finally:
    sys.path[:] = _SAVED_PATH

SMOKE_PATH = REPO_ROOT / "scripts" / "smoke" / "smoke_core.py"
MODULE_NAME = "smoke_core_from_cli_tests"
EXPECTED_IDS = ["explain", "summary", "generate_course", "extract_syllabus"]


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


def test_load_cases_lists_four_cases_with_inputs(smoke: ModuleType) -> None:
    cases = smoke.load_cases()
    assert [case.id for case in cases] == EXPECTED_IDS
    for case in cases:
        assert case.input_path.is_file(), case.input_path
    assert _case(smoke, "generate_course").system == COURSE_SYSTEM_PROMPT
    assert _case(smoke, "extract_syllabus").system == SYLLABUS_SYSTEM_PROMPT


def test_run_case_json_shape_checks(smoke: ModuleType) -> None:
    cases = (
        ("generate_course", '{"items": []}', True),
        ("generate_course", '{"items": "not a list"}', False),
        ("generate_course", "not json", False),
        ("extract_syllabus", '{"modules": [{"title": "a", "body": "b"}]}', True),
        ("extract_syllabus", '{"modules": [{"title": "a"}]}', False),
        ("extract_syllabus", "plain words", False),
        ("generate_course", '```json\n{"items": []}\n```', True),
        ("extract_syllabus", '```\n{"modules": [{"title": "a", "body": "b"}]}\n```', True),
        ("extract_syllabus", '```json\n{"modules": [{"title": "a"}]}\n```', False),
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
