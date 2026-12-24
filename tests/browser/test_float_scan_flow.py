"""End-to-end floating menu scan flow in a real browser, with real mouse input.

The built extension runs on scan_once.html against the stub core (stub_core.py). The mascot in the pin bar
(`.kata-float .pinwrap .pinbtn`, ui/card/pinView.tsx) opens the main card (`.card-main`); its scan button
(`.card-main .scan`) starts a scan and the scan card (`.card-scan`, ui/card/cardScan.tsx) shows the state:
`.status.scanning` while running, with the stop button (`.card-scan .stop`), and `.status.error` when failed.
Every click is real input: Chrome gets CDP `Input.dispatchMouseEvent`, Firefox gets ActionChains. A running
job (`/jobs/1` status "running") keeps the scan running until stop; a failed job (`/jobs/1` status "failed")
shows the failed state. Runs once per browser (browser_name param, see conftest.py); nothing here reaches
beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import deep_exists, deep_find, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

# A page with enough text to scan: pageRefusal answers near_empty below NEAR_EMPTY_CHARS (pageCheck.ts) of
# block text, and float.html has less. A refused scan leaves `scanning` almost at once, and cardScan.tsx
# renders Stop only while scanning, so no Stop stays to be clicked.
SCAN_PAGE_PATH = "/scan_once.html"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
MASCOT_SELECTOR = ".kata-float .pinwrap .pinbtn"
CARD_SELECTOR = ".card-main"
SCAN_BUTTON_SELECTOR = ".card-main .scan"
STOP_BUTTON_SELECTOR = ".card-scan .stop"
# Scan card status classes: `status scanning` while running, `status error` when failed.
RUNNING_STATUS_SELECTOR = ".card-scan .status.scanning"
FAILED_STATUS_SELECTOR = ".card-scan .banner.err"
# Back to idle: Stop returns the card to the main screen, whose scan button is shown again.
IDLE_SELECTOR = ".card-main .scan"
# Centre of the element in viewport CSS pixels, plus its size: a hidden (display none) element has no size.
CENTER_SCRIPT = (
    "const r = arguments[0].getBoundingClientRect();"
    "return {x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height};"
)
WAIT_SECONDS = 10
VIEWPORT = (1280, 800)
RUNNING_ROUTES = {"/jobs": {"id": 1}, "/jobs/1": {"status": "running"}}
FAILED_ROUTES = {"/jobs": {"id": 1}, "/jobs/1": {"status": "failed"}}


def _cdp_click(driver: Any, x: float, y: float) -> None:
    for kind, buttons in (("mousePressed", 1), ("mouseReleased", 0)):
        driver.execute_cdp_cmd(
            "Input.dispatchMouseEvent",
            {"type": kind, "x": x, "y": y, "button": "left", "buttons": buttons, "clickCount": 1},
        )


def _mouse_click(driver: Any, browser_name: str, css: str) -> bool:
    """Click the visible element matching css with real input; False while it is missing or hidden."""
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.common.action_chains import ActionChains

    element = deep_find(driver, css)
    if element is None:
        return False
    center = driver.execute_script(CENTER_SCRIPT, element)
    if center["width"] <= 0 or center["height"] <= 0:
        return False
    if browser_name == "chrome":
        _cdp_click(driver, center["x"], center["y"])
    else:
        ActionChains(driver).move_to_element(element).click().perform()
    return True


def _open_float(driver: Any, page_server: str, base_url: str) -> Any:
    """Seed the session, open the scan page and return a wait on the expanded pin."""
    from selenium.webdriver.support.ui import WebDriverWait

    seed_session(driver, base_url)
    grant_host_permission(driver, base_url)
    driver.get(f"{page_server}{SCAN_PAGE_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    return wait


def _start_scan(browser_name: str, wait: Any) -> None:
    # The card is closed at first: the mascot opens it, then its idle scan button starts the scan.
    wait.until(lambda d: _mouse_click(d, browser_name, MASCOT_SELECTOR))
    wait.until(lambda d: deep_exists(d, CARD_SELECTOR))
    wait.until(lambda d: _mouse_click(d, browser_name, SCAN_BUTTON_SELECTOR))


@pytest.mark.core
def test_float_scan_runs_then_stop_returns_to_idle(
    driver: Any, page_server: str, browser_name: str
) -> None:
    driver.set_window_size(*VIEWPORT)
    open_panel(driver, browser_name)
    with stub_core(RUNNING_ROUTES) as base_url:
        wait = _open_float(driver, page_server, base_url)
        _start_scan(browser_name, wait)
        wait.until(lambda d: deep_exists(d, RUNNING_STATUS_SELECTOR))

        wait.until(lambda d: _mouse_click(d, browser_name, STOP_BUTTON_SELECTOR))
        wait.until(lambda d: deep_exists(d, IDLE_SELECTOR))
        assert deep_exists(driver, RUNNING_STATUS_SELECTOR) is False


def test_float_scan_failure_shows_failed_state(
    driver: Any, page_server: str, browser_name: str
) -> None:
    driver.set_window_size(*VIEWPORT)
    open_panel(driver, browser_name)
    with stub_core(FAILED_ROUTES) as base_url:
        wait = _open_float(driver, page_server, base_url)
        _start_scan(browser_name, wait)
        wait.until(lambda d: deep_exists(d, FAILED_STATUS_SELECTOR))
        assert deep_exists(driver, FAILED_STATUS_SELECTOR) is True
        assert deep_exists(driver, RUNNING_STATUS_SELECTOR) is False
