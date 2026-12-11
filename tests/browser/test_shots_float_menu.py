"""Floating menu scan states: screenshots of the pin menu with the scan idle, running and failed.

The built content.js runs on float.html against the stub core. The mascot in the pin bar
(`.kata-float .pinwrap .pinbtn`, ui/card/pinView.tsx) opens the main card (`.card-main`). Idle shows the
card's scan button; the scan button starts a scan, and the stub job then answers running or failed (the scan
card's `.status.scanning` or `.status.error`, ui/card/cardScan.tsx).
Each case saves the open card through shots.py shoot as float-<state>-<scheme>-<browser>-<width>.png, per
browser, colour scheme and window size from shot_screens.json. Without KATA_BROWSER_SHOTS_DIR the shoot
call writes nothing. Nothing here reaches beyond 127.0.0.1 (the stub core and the float page).
"""

from __future__ import annotations

import os
from typing import Any

import pytest

from browser.panel_page import deep_exists, deep_find, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core
from tests.browser.shots import SHOTS_DIR_ENV, load_shot_plan, set_viewport, shoot

PLAN = load_shot_plan()
FLOAT_PATH = "/float.html"
WAIT_SECONDS = 10
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
MASCOT_SELECTOR = ".kata-float .pinwrap .pinbtn"
SCAN_START_SELECTOR = ".card-main .scan"
SCAN_STATES = ("idle", "running", "failed")
# The view that shows each scan state: idle is the main card's scan button, the others the scan card's status.
SCAN_VIEW_SELECTOR = {
    "idle": ".card-main .scan",
    "running": ".card-scan .status.scanning",
    "failed": ".card-scan .status.error",
}
CLASSIFICATION = {"area_id": 2, "topic_id": 3, "area": "net", "topic": "tcp", "candidates": []}
# The idle case never starts a scan, so the stub needs no routes for it.
SCAN_ROUTES: dict[str, dict[str, Any]] = {
    "idle": {},
    "running": {
        "/scan/classification": CLASSIFICATION,
        "/jobs": {"id": 1},
        "/jobs/1": {"status": "running"},
    },
    "failed": {
        "/scan/classification": CLASSIFICATION,
        "/jobs": {"id": 1},
        "/jobs/1": {"status": "failed"},
    },
}


def _click_when_present(driver: Any, selector: str) -> bool:
    """Click the first element matching selector, in the light DOM or an open shadow root; False when none."""
    element = deep_find(driver, selector)
    if element is None:
        return False
    driver.execute_script("arguments[0].click()", element)
    return True


@pytest.mark.parametrize("scan_state", SCAN_STATES)
@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_float_menu_scan_shots(
    driver: Any,
    page_server: str,
    browser_name: str,
    color_scheme: str,
    width: int,
    height: int,
    scan_state: str,
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(SCAN_ROUTES[scan_state], received) as core_base:
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
        wait.until(lambda d: _click_when_present(d, MASCOT_SELECTOR))
        if scan_state != "idle":
            wait.until(lambda d: _click_when_present(d, SCAN_START_SELECTOR))
            wait.until(lambda _d: any(request.endswith("/jobs/1") for request in received))
        wait.until(lambda d: deep_exists(d, SCAN_VIEW_SELECTOR[scan_state]))
        saved = shoot(driver, f"float-{scan_state}-{color_scheme}", browser_name, width)
    if os.environ.get(SHOTS_DIR_ENV):
        assert saved is not None and saved.is_file(), (
            f"no shot written for float-{scan_state}-{color_scheme}"
        )
    else:
        assert saved is None, "shoot wrote a file although the shots directory is unset"
