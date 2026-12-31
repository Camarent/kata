"""Browser proof: the compact panel header shows one connection status and no app name or server URL.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core and the extension pages).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.shots import save_shot, set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

HEADER_SELECTOR = ".panel-head"
APP_NAME_SELECTOR = ".panel-head .app-name"
CONNIND_SELECTOR = ".panel-head .connind"
CONNECTED_TEXT = "Connected"
MAX_HEADER_HEIGHT_PX = 48
# Header height and text, the number of leaf elements on the whole page whose text is exactly the
# status (the second status line sat below the header), and the number of app name elements in
# the page (script arguments: the selectors and the status text).
HEADER_METRICS_SCRIPT = """
const head = document.querySelector(arguments[0]);
return {
  height: head ? head.getBoundingClientRect().height : -1,
  text: head ? head.textContent : '',
  connectedLeaves: [...document.body.querySelectorAll('*')].filter(
    (el) => (el.children.length === 0 && el.textContent.trim() === arguments[2])
      || el.getAttribute('aria-label') === arguments[2]
  ).length,
  appNameCount: document.querySelectorAll(arguments[1]).length,
};
"""
# The status is the connection dot's accessible name (aria-label): the dot draws no text.
CONNECTED_WAIT_SCRIPT = (
    "const el = document.querySelector(arguments[0]);"
    "return !!el && el.getAttribute('aria-label') === arguments[1];"
)


SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
OPEN_CONNECTION_SELECTOR = ".open-connection"
MOVED_BUTTON_SELECTORS = [
    ".settings-connection wa-button.change-server",
    ".settings-connection wa-button.disconnect",
]
SIGN_OUT_SELECTOR = ".settings-connection wa-button.sign-out"
NARROW_VIEWPORT = (390, 844)
# Border and padding of each button host (script argument: the selectors). The Web Awesome button
# draws its own box inside the host, so any host border or padding shows as a second box.
HOST_BOX_SCRIPT = """
return arguments[0].map((selector) => {
  const style = getComputedStyle(document.querySelector(selector));
  return [style.borderTopWidth, style.borderLeftWidth, style.paddingTop, style.paddingLeft];
});
"""
# Border of the Web Awesome base box inside a button host (script argument: the host selector). The
# host of Sign out has no border, so this is the box that still draws one.
SHADOW_BASE_BORDER_SCRIPT = """
const host = document.querySelector(arguments[0]);
const base = host && host.shadowRoot ? host.shadowRoot.querySelector('[part~="base"]') : null;
return base ? getComputedStyle(base).borderTopWidth : '';
"""
# The app name count and its rendered width (script argument: the app name selector).
APP_NAME_SCRIPT = """
const name = document.querySelector(arguments[0]);
return {
  count: document.querySelectorAll(arguments[0]).length,
  width: name ? name.getBoundingClientRect().width : -1,
};
"""
CLICK_WHEN_PRESENT_SCRIPT = (
    "const el = document.querySelector(arguments[0]); if (el) el.click(); return !!el;"
)
ALL_PRESENT_SCRIPT = "return arguments[0].every((selector) => !!document.querySelector(selector));"


def _open_connected_panel(driver: Any, browser_name: str, base_url: str) -> None:
    seed_session(driver, base_url)
    grant_host_permission(driver, base_url)
    driver.get(panel_url(browser_name))


def _header_metrics(driver: Any, browser_name: str) -> tuple[dict[str, Any], str]:
    """Open a signed-in panel against the stub core, wait for the Connected indicator, read the header."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    with stub_core({}) as base_url:
        _open_connected_panel(driver, browser_name, base_url)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(CONNECTED_WAIT_SCRIPT, CONNIND_SELECTOR, CONNECTED_TEXT)
        )
        metrics = driver.execute_script(
            HEADER_METRICS_SCRIPT, HEADER_SELECTOR, APP_NAME_SELECTOR, CONNECTED_TEXT
        )
    return metrics, base_url


def test_header_compact_one_status(browser_name: str, driver: Any) -> None:
    metrics, _ = _header_metrics(driver, browser_name)
    assert metrics["height"] <= MAX_HEADER_HEIGHT_PX, metrics
    # The connected header draws no app name: the compact header keeps only the status and the buttons.
    assert metrics["appNameCount"] == 0, metrics
    assert metrics["connectedLeaves"] == 1, metrics


def test_server_url_not_in_header(browser_name: str, driver: Any) -> None:
    metrics, base_url = _header_metrics(driver, browser_name)
    assert base_url not in metrics["text"], metrics["text"]


def test_moved_buttons_have_no_second_box(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    set_viewport(driver, *NARROW_VIEWPORT)
    with stub_core({}) as base_url:
        _open_connected_panel(driver, browser_name, base_url)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        for selector in (SETTINGS_TAB_SELECTOR, OPEN_CONNECTION_SELECTOR):
            wait.until(lambda d: d.execute_script(CLICK_WHEN_PRESENT_SCRIPT, selector))
        wait.until(
            lambda d: d.execute_script(
                ALL_PRESENT_SCRIPT, [*MOVED_BUTTON_SELECTORS, SIGN_OUT_SELECTOR]
            )
        )
        boxes = driver.execute_script(HOST_BOX_SCRIPT, MOVED_BUTTON_SELECTORS)
        sign_out_box = driver.execute_script(HOST_BOX_SCRIPT, [SIGN_OUT_SELECTOR])
        control_border = driver.execute_script(SHADOW_BASE_BORDER_SCRIPT, SIGN_OUT_SELECTOR)
        save_shot(driver, f"settings-connection-{browser_name}-{NARROW_VIEWPORT[0]}")
    assert boxes == [["0px"] * 4] * len(MOVED_BUTTON_SELECTORS), boxes
    assert sign_out_box == [["0px"] * 4], sign_out_box
    # The control: the base box inside the Sign out host still draws its border, so the host reading is not empty.
    assert control_border not in ("", "0px"), control_border


def test_signed_out_header_shows_app_name(browser_name: str, driver: Any) -> None:
    open_panel(driver, browser_name)
    set_viewport(driver, *NARROW_VIEWPORT)
    name = driver.execute_script(APP_NAME_SCRIPT, APP_NAME_SELECTOR)
    assert name["count"] == 1, name
    assert name["width"] > 1, name


# The chip text and the Settings button, read at the page width (script arguments: the chip and
# Settings selectors). A chip whose scrollWidth is above its clientWidth cuts its text with ellipsis.
HEADER_FIT_SCRIPT = """
const chip = document.querySelector(arguments[0]);
const settings = document.querySelector(arguments[1]);
return {
  chipScroll: chip ? chip.scrollWidth : -1,
  chipClient: chip ? chip.clientWidth : -1,
  settingsRight: settings ? settings.getBoundingClientRect().right : -1,
  examPresent: !!document.querySelector(arguments[2]),
  pageWidth: document.documentElement.clientWidth,
};
"""
EXAM_SWITCH_SELECTOR = ".panel-head wa-switch.exam-mode-switch"
HEADER_FIT_WIDTHS = [390, 360]


@pytest.mark.parametrize("width", HEADER_FIT_WIDTHS)
def test_connind_text_not_cut_at_narrow_width(browser_name: str, driver: Any, width: int) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    set_viewport(driver, width, NARROW_VIEWPORT[1])
    with stub_core({}) as base_url:
        _open_connected_panel(driver, browser_name, base_url)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(CONNECTED_WAIT_SCRIPT, CONNIND_SELECTOR, CONNECTED_TEXT)
        )
        fit = driver.execute_script(
            HEADER_FIT_SCRIPT, CONNIND_SELECTOR, SETTINGS_TAB_SELECTOR, EXAM_SWITCH_SELECTOR
        )
    # A missing element reads -1 and would pass the fit checks below: require each one to exist first.
    assert fit["chipScroll"] >= 0 and fit["chipClient"] >= 0, fit
    assert fit["settingsRight"] >= 0, fit
    assert fit["examPresent"] is True, fit
    assert fit["chipScroll"] <= fit["chipClient"], fit
    assert fit["settingsRight"] <= fit["pageWidth"], fit
