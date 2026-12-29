"""Shared test setup: marks each test by its tier from the directory it lives in.

tests/core gets `integration` (database tests), tests/e2e gets `e2e`, tests/browser gets
`browser` (real browser through selenium). tests/foundation and tests/worker get no tier mark.
The markers themselves are registered in pyproject.toml.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

TESTS_DIR = Path(__file__).resolve().parent
TIER_MARKS = {
    "core": pytest.mark.integration,
    "e2e": pytest.mark.e2e,
    "browser": pytest.mark.browser,
}
SHOTS_FILE_PREFIX = "test_shots_"
# Screenshot files of tests/browser that are not shots cases: the helper checks and the plan-union check.
SHOTS_EXCLUDED_FILES = frozenset({"test_shots_helper.py", "test_shots_plan_union.py"})


def _opt_in_pattern(marker: str) -> re.Pattern[str]:
    # An opt-in marker runs only when the marker expression selects it (-m <marker>, or
    # -m "<marker> and x"). A negated "not <marker>" or "not (<marker>)" does not count.
    # The two-space forms ("not  <marker>") are covered too.
    return re.compile(rf"(?<!not )(?<!not  )(?<!not \()(?<!not  \()\b{marker}\b")


# Browser tests are opt-in (-m browser, or -m "browser and firefox" from check-all.sh).
BROWSER_OPT_IN_PATTERN = _opt_in_pattern("browser")
# Live-model tests are opt-in: they call a real model, so they run only with -m live_model.
LIVE_MODEL_OPT_IN_PATTERN = _opt_in_pattern("live_model")
OPT_IN_PATTERNS = {"browser": BROWSER_OPT_IN_PATTERN, "live_model": LIVE_MODEL_OPT_IN_PATTERN}


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line(
        "markers", "shots: a browser test that takes screenshots, set by tests/conftest.py"
    )


def _is_shots_file(path: Path) -> bool:
    return (
        path.parent == TESTS_DIR / "browser"
        and path.name.startswith(SHOTS_FILE_PREFIX)
        and path.name not in SHOTS_EXCLUDED_FILES
    )


def pytest_sessionfinish(session: pytest.Session) -> None:
    # Runs that never request the leak fixture (browser runs) still drop the scratch template.
    # Only a run that imported the helper and created a database can hold a template.
    scratch = sys.modules.get("support.scratch_db")
    cfg = None if scratch is None else scratch.template_config()
    if cfg is not None:
        scratch.drop_pooled_database(cfg)
        scratch.drop_template_database(cfg)


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    markexpr = str(config.getoption("markexpr"))
    kept: list[pytest.Item] = []
    deselected: list[pytest.Item] = []
    for item in items:
        path = Path(item.path).resolve()
        if path.is_relative_to(TESTS_DIR):
            tier = path.relative_to(TESTS_DIR).parts[0]
            mark = TIER_MARKS.get(tier)
            if mark is not None:
                item.add_marker(mark)
            if _is_shots_file(path):
                item.add_marker(pytest.mark.shots)
        opt_in_missing = any(
            item.get_closest_marker(name) is not None and pattern.search(markexpr) is None
            for name, pattern in OPT_IN_PATTERNS.items()
        )
        if opt_in_missing:
            deselected.append(item)
            continue
        kept.append(item)
    if deselected:
        items[:] = kept
        config.hook.pytest_deselected(items=deselected)
