"""The core marker: one browser case per user flow carries it, and no other browser case does.

Collection runs in a subprocess (collect-only, no browser starts), so the browser conftest registers
its markers and the opt-in rule in tests/conftest.py applies, the same way check-all.sh selects them.
"""

from __future__ import annotations

import functools
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
BROWSER_DIR = REPO / "tests" / "browser"
COLLECT_TIMEOUT_SECONDS = 300
ENGINES = ("firefox", "chrome")
# One core browser case per user flow: flow name -> the test function that carries the core marker.
FLOW_TESTS = {
    "sign in": "test_oidc_sign_in_refresh_and_sign_out",
    "scan": "test_float_scan_runs_then_stop_returns_to_idle",
    "mark": "test_block_menu_opens_on_hover_and_ignore_sends_request",
    "track create": "test_panel_track_create_save_sends_track_and_shows_row",
    "exam": "test_panel_exam_result_screen",
    "course": "test_panel_course_page_with_version",
}


@functools.cache
def _collect(marker_expression: str) -> list[str]:
    """Return the node ids pytest collects from the browser folder for a -m expression."""
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "--collect-only",
            "-q",
            "-p",
            "no:cacheprovider",
            "-m",
            marker_expression,
            str(BROWSER_DIR),
        ],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=COLLECT_TIMEOUT_SECONDS,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    return [line for line in result.stdout.splitlines() if "::" in line]


def _functions(node_ids: list[str]) -> list[str]:
    """Return one entry per test function: the node id without its parameter suffix."""
    return sorted({node_id.split("[")[0] for node_id in node_ids})


@pytest.mark.parametrize("flow", list(FLOW_TESTS), ids=list(FLOW_TESTS))
def test_each_flow_has_exactly_one_core_function(flow: str) -> None:
    functions = _functions(_collect("browser and core"))
    carrying = [function for function in functions if function.endswith(f"::{FLOW_TESTS[flow]}")]
    assert len(carrying) == 1, f"flow {flow!r}: {carrying}"


def test_no_core_function_outside_the_flows() -> None:
    functions = _functions(_collect("browser and core"))
    names = sorted(function.split("::")[-1] for function in functions)
    assert names == sorted(FLOW_TESTS.values())


def test_smoke_selects_only_the_panel_flow_per_engine() -> None:
    collected = sorted(_collect("browser and smoke"))
    expected = sorted(
        f"tests/browser/test_panel_flow.py::test_panel_flow[{engine}]" for engine in ENGINES
    )
    assert collected == expected
