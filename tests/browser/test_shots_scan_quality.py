"""Scan-quality screenshots: a running scan, a done scan and a failed chunk, per browser and colour scheme.

Each case drives one scan state through the scan helper of test_shots_panel_scan and saves two PNGs through
browser.shots.save_shot: the side panel at 360 px wide, then the lesson page at 1280x800. The names are
scan-quality-<state>-<browser>-<scheme>-<surface>.png. Without KATA_BROWSER_SHOTS_DIR nothing is written.
Nothing here reaches beyond 127.0.0.1 (the stub core and the lesson page).
"""

from __future__ import annotations

import os
from typing import Any

import pytest

from browser.panel_page import force_scheme
from tests.browser.shots import SHOTS_DIR_ENV, load_shot_plan, save_shot, set_viewport
from tests.browser.stub_core import GRAPH_CLAIM_ANSWER
from tests.browser.test_shots_panel_scan import (
    SCANNING_TEXT,
    STUB_ROUTES_DONE,
    STUB_ROUTES_FAILED,
    STUB_ROUTES_RUNNING,
    _scan_screen,
)

PLAN = load_shot_plan()
PANEL_SIZE = (360, 800)
PAGE_SIZE = (1280, 800)
# The lesson tab is the first window handle: _scan_screen opens it before the panel tab.
LESSON_HANDLE_INDEX = 0
# Scan state -> (stub job routes, text that marks the state drawn; None waits for the scanning text to clear).
SCAN_STATES: dict[str, tuple[dict[str, Any], str | None]] = {
    "running": (STUB_ROUTES_RUNNING, SCANNING_TEXT),
    "done": (STUB_ROUTES_DONE, GRAPH_CLAIM_ANSWER),
    "failed": (STUB_ROUTES_FAILED, None),
}


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("state", list(SCAN_STATES))
def test_scan_quality_shots(
    browser_name: str,
    color_scheme: str,
    state: str,
    driver: Any,
    page_server: str,
) -> None:
    routes, ready_text = SCAN_STATES[state]
    force_scheme(driver, browser_name, color_scheme)
    set_viewport(driver, *PANEL_SIZE)
    prefix = f"scan-quality-{state}-{browser_name}-{color_scheme}"
    with _scan_screen(driver, browser_name, page_server, routes, ready_text, color_scheme):
        panel = save_shot(driver, f"{prefix}-panel")
        driver.switch_to.window(driver.window_handles[LESSON_HANDLE_INDEX])
        set_viewport(driver, *PAGE_SIZE)
        page = save_shot(driver, f"{prefix}-page")
    if os.environ.get(SHOTS_DIR_ENV):
        for saved in (panel, page):
            assert saved is not None and saved.is_file(), f"no shot written: {saved}"
            assert saved.stat().st_size > 0, f"empty shot: {saved}"
    else:
        assert panel is None and page is None, (
            "shoot wrote a file although the shots directory is unset"
        )
