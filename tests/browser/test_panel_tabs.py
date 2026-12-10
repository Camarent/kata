"""Browser proof: the active panel tab keeps its label clear of the highlight edge at 390 px.

The active tab is the wa-tab with aria-current. Its highlight is the wa-tab's shadow base part; the label is
the text range of the wa-tab's light DOM. Gaps are measured from the label's text box to the highlight box on
each side, and the label must sit inside the tab bar. Runs once per browser (browser_name param, see conftest.py).
A missing browser, driver or selenium skips that case; nothing here reaches beyond 127.0.0.1.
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
ACTIVE_TAB_SELECTOR = "nav.tabs wa-tab[aria-current]"
TAB_BAR_SELECTOR = "nav.tabs"
# Minimum distance in px from the label's text box to the highlight edge, on every side.
MIN_LABEL_GAP_PX = 8
# Measures the active tab: the gap from its label text box to its highlight box on each side, and the box of
# the tab bar. The text box is the range over the wa-tab's own text; the highlight is its base part.
ACTIVE_TAB_GEOMETRY_SCRIPT = """
const tab = document.querySelector(arguments[0]);
const bar = document.querySelector(arguments[1]);
const base = (tab.shadowRoot && tab.shadowRoot.querySelector('[part~="base"]')) || tab;
const highlight = base.getBoundingClientRect();
const range = document.createRange();
range.selectNodeContents(tab);
const label = range.getBoundingClientRect();
const barBox = bar.getBoundingClientRect();
return {
  gapLeft: label.left - highlight.left,
  gapRight: highlight.right - label.right,
  gapTop: label.top - highlight.top,
  gapBottom: highlight.bottom - label.bottom,
  labelLeft: label.left,
  labelRight: label.right,
  barLeft: barBox.left,
  barRight: barBox.right,
  tabClipped: tab.scrollWidth > tab.clientWidth,
};
"""


# Each tab label: whether its text sits on one line (a single client rect, no taller than one line box).
TAB_LINES_SCRIPT = """
const tabs = Array.from(document.querySelectorAll('nav.tabs wa-tab'));
return tabs.map((tab) => {
  const range = document.createRange();
  range.selectNodeContents(tab);
  const rects = range.getClientRects();
  const lineHeight = parseFloat(getComputedStyle(tab).lineHeight) || range.getBoundingClientRect().height;
  return {
    label: tab.textContent.trim(),
    rects: rects.length,
    height: range.getBoundingClientRect().height,
    lineHeight: lineHeight,
  };
});
"""


def _open_connected_panel_390(driver: Any, browser_name: str, page_server: str) -> None:
    """Opens the connected panel at 390 px; returns once the tab bar has rendered."""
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


def _open_active_tab_geometry(driver: Any, browser_name: str, page_server: str) -> dict[str, Any]:
    """Opens the connected panel at 390 px on its active tab and returns the geometry of that tab."""
    _open_connected_panel_390(driver, browser_name, page_server)
    return driver.execute_script(ACTIVE_TAB_GEOMETRY_SCRIPT, ACTIVE_TAB_SELECTOR, TAB_BAR_SELECTOR)


def test_tab_label_gap_to_highlight_edge(browser_name: str, driver: Any, page_server: str) -> None:
    geometry = _open_active_tab_geometry(driver, browser_name, page_server)
    gaps = {
        "left": geometry["gapLeft"],
        "right": geometry["gapRight"],
        "top": geometry["gapTop"],
        "bottom": geometry["gapBottom"],
    }
    too_close = {side: gap for side, gap in gaps.items() if gap < MIN_LABEL_GAP_PX}
    assert not too_close, (too_close, geometry)


def test_scan_results_label_not_clipped_390(
    browser_name: str, driver: Any, page_server: str
) -> None:
    geometry = _open_active_tab_geometry(driver, browser_name, page_server)
    assert not geometry["tabClipped"], geometry
    assert geometry["labelLeft"] >= geometry["barLeft"], geometry
    assert geometry["labelRight"] <= geometry["barRight"], geometry


def test_every_tab_label_one_line_390(browser_name: str, driver: Any, page_server: str) -> None:
    _open_connected_panel_390(driver, browser_name, page_server)
    tab_count = driver.execute_script("return document.querySelectorAll('nav.tabs wa-tab').length")
    assert tab_count == 4, tab_count
    wrapped = []
    for index in range(tab_count):
        driver.execute_script(
            "document.querySelectorAll('nav.tabs wa-tab')[arguments[0]].click()", index
        )
        lines = driver.execute_script(TAB_LINES_SCRIPT)
        assert len(lines) == tab_count, lines
        wrapped.extend(
            line
            for line in lines
            if line["rects"] != 1 or line["height"] > line["lineHeight"]
        )
    assert not wrapped, wrapped
