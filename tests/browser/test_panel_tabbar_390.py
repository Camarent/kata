"""Browser proof: every tab label of the panel tab bar sits on one line and inside its tab at 390 px.

Each wa-tab in nav.tabs is read: the label is the text range of the wa-tab's light DOM. A label passes when its
rendered height is under 1.6 times its computed line-height (one line) and its text box stays inside the tab.
Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium skips that
case; nothing here reaches beyond 127.0.0.1.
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
NARROW_HEIGHT = 844
TAB_SELECTOR = "nav.tabs wa-tab"
ACTIVE_TAB_SELECTOR = "nav.tabs wa-tab[aria-current]"
EXPECTED_TAB_COUNT = 4
# A label on one line is at most this many line-heights tall.
MAX_LINE_HEIGHT_RATIO = 1.6
# Per tab: the label text box height, the computed line-height, and whether the text box sits inside the tab.
TAB_LABEL_SCRIPT = """
const tabs = Array.from(document.querySelectorAll(arguments[0]));
return tabs.map((tab) => {
  const range = document.createRange();
  range.selectNodeContents(tab);
  const label = range.getBoundingClientRect();
  const box = tab.getBoundingClientRect();
  const lineHeight = parseFloat(getComputedStyle(tab).lineHeight);
  return {
    text: tab.textContent.trim(),
    height: label.height,
    lineHeight: lineHeight,
    insideTab: label.left >= box.left && label.right <= box.right,
  };
});
"""


def _open_connected_panel_390(driver: Any, browser_name: str, page_server: str) -> None:
    """Opens the connected panel at 390 px; returns once the active tab has rendered."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, NARROW_WIDTH, NARROW_HEIGHT)
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    # The panel opens in a window of its own: size its viewport again, firefox keeps a narrower one.
    set_viewport(driver, NARROW_WIDTH, NARROW_HEIGHT)
    with stub_core({}) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{ACTIVE_TAB_SELECTOR}')")
        )


def test_tab_labels_one_line_inside_tab_390(
    browser_name: str, driver: Any, page_server: str
) -> None:
    _open_connected_panel_390(driver, browser_name, page_server)
    labels = driver.execute_script(TAB_LABEL_SCRIPT, TAB_SELECTOR)
    assert len(labels) == EXPECTED_TAB_COUNT, labels
    wrapped = [
        label for label in labels if label["height"] >= MAX_LINE_HEIGHT_RATIO * label["lineHeight"]
    ]
    clipped = [label for label in labels if not label["insideTab"]]
    assert not wrapped, wrapped
    assert not clipped, clipped
