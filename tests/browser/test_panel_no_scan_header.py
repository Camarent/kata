"""Browser proof: no scan header sits above the content on the Scan, Courses and Tracks tabs.

The permanent scan header (Scan results, Scanning, Open) is gone from the panel: the status slot draws only while a
scan has chunks. This test fails if a scan header text returns above the tab bar. It checks at 390 px and at desktop
width, in every browser (browser_name param, see conftest.py). A missing browser, driver or selenium skips that case;
nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

LESSON_PATH = "/lesson.html"
NARROW_WIDTH = 390
DESKTOP_WIDTH = 1280
VIEWPORT_HEIGHT = 844
ACTIVE_TAB_SELECTOR = "nav.tabs wa-tab[aria-current]"
TAB_CLASSES = ("tab-scan", "tab-courses", "tab-tracks")
SCAN_HEADER_TEXTS = ("Scan results", "Scanning", "Open")
# Elements above the tab bar whose own text is one of the scan header texts. The tab bar itself is excluded.
SCAN_HEADER_SCRIPT = """
const bar = document.querySelector('nav.tabs');
const barTop = bar.getBoundingClientRect().top;
const texts = arguments[0];
return Array.from(document.querySelectorAll('body *'))
  .filter((node) => !bar.contains(node) && node.getBoundingClientRect().bottom <= barTop)
  .filter((node) => texts.includes(node.textContent.trim()) && node.children.length === 0)
  .map((node) => node.textContent.trim());
"""


def _open_connected_panel(driver: Any, browser_name: str, page_server: str, width: int) -> None:
    """Opens the connected panel at the given width; returns once the active tab has rendered."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, width, VIEWPORT_HEIGHT)
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    # The panel opens in a window of its own: size its viewport again, firefox keeps a narrower one.
    set_viewport(driver, width, VIEWPORT_HEIGHT)
    with stub_core({}) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{ACTIVE_TAB_SELECTOR}')")
        )


def _scan_headers_on_tab(driver: Any, tab_class: str) -> list[str]:
    """Clicks the tab and returns the scan header texts found above the tab bar."""
    driver.execute_script(
        "document.querySelector(arguments[0]).click();", f"nav.tabs wa-tab.{tab_class}"
    )
    return list(driver.execute_script(SCAN_HEADER_SCRIPT, list(SCAN_HEADER_TEXTS)))


@pytest.mark.parametrize("width", [NARROW_WIDTH, DESKTOP_WIDTH], ids=["390px", "desktop"])
def test_no_scan_header_above_content(
    browser_name: str, driver: Any, page_server: str, width: int
) -> None:
    _open_connected_panel(driver, browser_name, page_server, width)
    found = {tab_class: _scan_headers_on_tab(driver, tab_class) for tab_class in TAB_CLASSES}
    assert all(texts == [] for texts in found.values()), found
