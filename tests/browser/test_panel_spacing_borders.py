"""Browser proof of the panel spacing: a border between tab buttons, a margin under the Scan button, under the sort
controls and under each track row, and track rows with no bullet dot and no default list offset.

Computed styles are read at 390 px and at a desktop width, in each browser (browser_name param, see conftest.py).
A missing browser, driver or selenium skips that case; nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

LESSON_PATH = "/lesson.html"
NARROW_WIDTH = 390
NARROW_HEIGHT = 844
DESKTOP_WIDTH = 1280
DESKTOP_HEIGHT = 900
TAB_SELECTOR = "nav.tabs wa-tab"
ACTIVE_TAB_SELECTOR = "nav.tabs wa-tab[aria-current]"
TRACKS_TAB_SELECTOR = "nav.tabs wa-tab.tab-tracks"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
TRACK_ROW_SELECTOR = "section.tracks-tab li.track-row"
SORT_CONTROL_SELECTOR = "section.tracks-tab .sort-row .sort-control"
# The spacing-scale token --space-2 (8px): the gap under a control or a row.
SPACE_2_PX = 8.0
TRACK_ID = 1
STUB_TRACKS = {
    "items": [
        {
            "id": TRACK_ID,
            "name": "Alpha",
            "deadline": "2027-01-01",
            "priority": 0,
            "status": "active",
            "items": [],
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        }
    ],
    "next_before_id": None,
}
# Per tab after the first: the border width on its left edge and on the previous tab's right edge.
TAB_BORDER_SCRIPT = """
const tabs = Array.from(document.querySelectorAll(arguments[0]));
return tabs.slice(1).map((tab, index) => ({
  left: parseFloat(getComputedStyle(tab).borderLeftWidth),
  previousRight: parseFloat(getComputedStyle(tabs[index]).borderRightWidth),
}));
"""
# The track row's list style and bottom margin, and its parent list's left offset and padding.
TRACK_LIST_SCRIPT = """
const row = document.querySelector(arguments[0]);
const style = getComputedStyle(row);
const list = getComputedStyle(row.parentElement);
return {
  listStyleType: style.listStyleType,
  rowMarginBottom: parseFloat(style.marginBottom),
  listMarginLeft: parseFloat(list.marginLeft),
  listPaddingLeft: parseFloat(list.paddingLeft),
};
"""


def _viewport_height(width: int) -> int:
    return NARROW_HEIGHT if width == NARROW_WIDTH else DESKTOP_HEIGHT


@contextmanager
def _connected_panel(
    driver: Any, browser_name: str, page_server: str, width: int, routes: dict[str, Any]
) -> Generator[None]:
    """Opens the connected panel at width px with the stub routes; yields once the active tab has rendered."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, width, _viewport_height(width))
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    # The panel opens in a window of its own: size its viewport again, firefox keeps a narrower one.
    set_viewport(driver, width, _viewport_height(width))
    with stub_core(routes, []) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{ACTIVE_TAB_SELECTOR}')")
        )
        yield


def _present(driver: Any, selector: str) -> bool:
    return bool(driver.execute_script(f"return !!document.querySelector('{selector}')"))


def _margin_bottom(driver: Any, selector: str) -> float:
    """Computed bottom margin of the selector's element, in CSS pixels."""
    return driver.execute_script(
        "return parseFloat(getComputedStyle(document.querySelector(arguments[0])).marginBottom);",
        selector,
    )


@pytest.mark.parametrize("width", [NARROW_WIDTH, DESKTOP_WIDTH], ids=["390px", "desktop"])
def test_tab_buttons_have_border_between(
    browser_name: str, driver: Any, page_server: str, width: int
) -> None:
    with _connected_panel(driver, browser_name, page_server, width, {}):
        borders = driver.execute_script(TAB_BORDER_SCRIPT, TAB_SELECTOR)
    assert borders, "the tab bar has no tabs to compare"
    # Each pair of neighbouring tabs shares a visible border edge.
    gaps = [b for b in borders if b["left"] <= 0 and b["previousRight"] <= 0]
    assert not gaps, gaps


@pytest.mark.parametrize("width", [NARROW_WIDTH, DESKTOP_WIDTH], ids=["390px", "desktop"])
def test_scan_button_has_margin_below(
    browser_name: str, driver: Any, page_server: str, width: int
) -> None:
    with _connected_panel(driver, browser_name, page_server, width, {}):
        assert _present(driver, SCAN_BUTTON_SELECTOR), "no Scan page button on the idle Scan page"
        assert _margin_bottom(driver, SCAN_BUTTON_SELECTOR) >= SPACE_2_PX


@pytest.mark.parametrize("width", [NARROW_WIDTH, DESKTOP_WIDTH], ids=["390px", "desktop"])
def test_sort_controls_have_margin_below(
    browser_name: str, driver: Any, page_server: str, width: int
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    with _connected_panel(driver, browser_name, page_server, width, {"/v1/tracks": STUB_TRACKS}):
        _click(driver, TRACKS_TAB_SELECTOR)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(lambda d: _present(d, SORT_CONTROL_SELECTOR))
        assert _margin_bottom(driver, SORT_CONTROL_SELECTOR) >= SPACE_2_PX


@pytest.mark.parametrize("width", [NARROW_WIDTH, DESKTOP_WIDTH], ids=["390px", "desktop"])
def test_track_box_has_margin_below(
    browser_name: str, driver: Any, page_server: str, width: int
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    with _connected_panel(driver, browser_name, page_server, width, {"/v1/tracks": STUB_TRACKS}):
        _click(driver, TRACKS_TAB_SELECTOR)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(lambda d: _present(d, TRACK_ROW_SELECTOR))
        assert _margin_bottom(driver, TRACK_ROW_SELECTOR) >= SPACE_2_PX


@pytest.mark.parametrize("width", [NARROW_WIDTH, DESKTOP_WIDTH], ids=["390px", "desktop"])
def test_track_rows_have_no_bullet_and_no_list_offset(
    browser_name: str, driver: Any, page_server: str, width: int
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    with _connected_panel(driver, browser_name, page_server, width, {"/v1/tracks": STUB_TRACKS}):
        _click(driver, TRACKS_TAB_SELECTOR)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(lambda d: _present(d, TRACK_ROW_SELECTOR))
        styles = driver.execute_script(TRACK_LIST_SCRIPT, TRACK_ROW_SELECTOR)
    assert styles["listStyleType"] == "none", styles
    assert styles["listPaddingLeft"] == 0, styles
    assert styles["listMarginLeft"] == 0, styles
    assert styles["rowMarginBottom"] >= SPACE_2_PX, styles


# The panel graph view renders no topic section yet, so the test builds the markup renderTopic makes
# (section.graph-topic > ul > li.graph-concept) under the Scan page and reads the concept's left margin.
CONCEPT_OFFSET_SCRIPT = """
const host = document.querySelector(arguments[0]);
const topic = document.createElement("section");
topic.className = "graph-topic";
const list = document.createElement("ul");
const concept = document.createElement("li");
concept.className = "graph-concept";
list.append(concept);
topic.append(list);
host.append(topic);
return parseFloat(getComputedStyle(concept).marginLeft);
"""
SCAN_RESULTS_SELECTOR = "section.scan-results"


@pytest.mark.parametrize("width", [NARROW_WIDTH, DESKTOP_WIDTH], ids=["390px", "desktop"])
def test_concept_under_topic_has_left_offset(
    browser_name: str, driver: Any, page_server: str, width: int
) -> None:
    with _connected_panel(driver, browser_name, page_server, width, {}):
        assert _present(driver, SCAN_RESULTS_SELECTOR), "no Scan page section to hold the graph"
        margin_left = driver.execute_script(CONCEPT_OFFSET_SCRIPT, SCAN_RESULTS_SELECTOR)
    assert margin_left >= SPACE_2_PX, margin_left


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")
