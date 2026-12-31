"""Panel layout at 360 pixels: each tab and one expanded scan result row, in light and dark, in each browser.

Each case opens one screen at a 360 pixel wide viewport against the stub core, asserts the layout (the tab
content is shown, the page has no horizontal overflow, the header controls share one row, no tab label is cut),
then saves the picture through browser.shots.save_shot. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import (
    PANEL_WAIT_SECONDS,
    click_retrying_stale,
    force_scheme,
    new_tab_keeping_scheme,
    open_panel,
    page_matches_scheme,
    panel_url,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import GRAPH_CLAIM_SOURCE, graph_routes, stub_core
from browser.waits import wait_until
from tests.browser.shots import save_shot, set_viewport

VIEWPORT_WIDTH = 360
VIEWPORT_HEIGHT = 720
LESSON_PATH = "/lesson.html"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
# Each tab by its tab class (extension/src/ui/panel/TabBar.tsx) and the element its content draws.
TAB_CONTENT: dict[str, tuple[str, str]] = {
    "today": ("today", "section.today"),
    "this-page": ("scan", "section.scan-results"),
    "goals": ("tracks", "section.tracks-tab"),
    "library": ("review", "section.lists-section"),
}
LIST_ID = 3
# The Library tab loads its lists, then the review marks; a 404 on either fails the tab load.
LIBRARY_ROUTES = {
    "/v1/lists": [{"id": LIST_ID, "name": "Week 1", "item_count": 0}],
    f"/v1/lists/{LIST_ID}/items": {"items": []},
    "/concepts/marks": [],
    "/v1/review/concepts": [],
}
CONCEPT_ID = 7
CONCEPT_NAME = "Sourdough starter"
DEFINITION_TEXT = "A live culture of flour and water that raises the dough."
CONCEPT_ROW_SELECTOR = "section.scan-results li.graph-concept"
TOGGLE_SELECTOR = f"{CONCEPT_ROW_SELECTOR} button.graph-toggle"
DETAIL_SELECTOR = "li.graph-concept .graph-detail"
DETAIL_MORE_SELECTOR = f"{DETAIL_SELECTOR} details.graph-more"
DETAIL_SOURCE_SELECTOR = f"{DETAIL_MORE_SELECTOR} .concept-tooltip-refs li"
# Scrolls each match into view and returns the texts of those drawn on screen; content of a closed <details>
# or content hidden by CSS is left out.
SHOWN_SOURCES_SCRIPT = """
return [...document.querySelectorAll(arguments[0])].filter((el) => {
  el.scrollIntoView({ block: "nearest" });
  return el.checkVisibility({ checkVisibilityCSS: true }) && el.getBoundingClientRect().height > 0;
}).map((el) => el.textContent.trim());
"""
POINT_ANSWER_SELECTOR = "section.scan-results li.graph-point .graph-a"
CONCEPTS_PAGE = {
    "page_key": "https://example.test/lesson",
    "concepts": [{"id": CONCEPT_ID, "name": CONCEPT_NAME, "trust": "high"}],
    "contexts": [],
    "mentions": [],
    "points": [
        {
            "id": 1,
            "question": "What is a sourdough starter?",
            "answer": DEFINITION_TEXT,
            "claim_source": None,
            "priority": "core",
            "private": False,
            "qtype": "definition",
            "quote": "",
            "trust": "high",
        },
        {
            "id": 2,
            "question": "Where does the starter definition come from?",
            "answer": "A baking handbook.",
            "claim_source": GRAPH_CLAIM_SOURCE,
            "priority": "supporting",
            "private": False,
            "qtype": "fact",
            "quote": "",
            "trust": "high",
        },
    ],
}
# The concept read the row makes on expand: its points carry the claim source the More section lists.
CONCEPT_DETAIL = {
    "id": CONCEPT_ID,
    "name": CONCEPT_NAME,
    "trust": "high",
    "contexts": [],
    "edges": [],
    "points": CONCEPTS_PAGE["points"],
}
SCAN_ROUTES = {
    "/scan/classification": {
        "area_id": 1,
        "topic_id": 1,
        "area": "cooking",
        "topic": "Baking",
        "candidates": [],
    },
    "/jobs": {"id": 1},
    "/jobs/1": {
        "status": "done",
        "output": {
            "blocks": [
                {
                    "blockId": 0,
                    "concepts": [
                        {
                            "word": "starter",
                            "conceptId": CONCEPT_ID,
                            "label": CONCEPT_NAME,
                            "definition": DEFINITION_TEXT,
                            "state": "new",
                            "candidates": [],
                        }
                    ],
                }
            ]
        },
    },
    **graph_routes([], CONCEPTS_PAGE, CONCEPT_ID, CONCEPT_DETAIL),
}
# Measures the page and the panel controls: horizontal overflow in pixels, the number of distinct top edges of
# the header controls (one row = 1), and the tab labels whose text is wider than their box (cut).
LAYOUT_SCRIPT = """
const rect = (el) => el.getBoundingClientRect();
const header = [...document.querySelectorAll('.panel-head button, .panel-head wa-button')].filter(
  (el) => rect(el).height > 0,
);
const tabs = [...document.querySelectorAll('nav.tabs wa-tab')];
return {
  overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  headerRows: new Set(header.map((el) => Math.round(rect(el).top))).size,
  headerCount: header.length,
  tabCount: tabs.length,
  cutTabs: tabs.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent.trim()),
};
"""
# Makes the lesson tab active (the background scans the active tab), then clicks the Scan page button.
# Arguments: the lesson path, then the Scan page button selector.
ACTIVATE_LESSON_AND_SCAN = """
const done = arguments[arguments.length - 1];
const lessonPath = arguments[0];
const scanSelector = arguments[1];
(async () => {
  const tabs = await chrome.tabs.query({});
  const lesson = tabs.find((tab) => tab.url && tab.url.endsWith(lessonPath));
  if (!lesson) throw new Error("lesson tab not found");
  await chrome.tabs.update(lesson.id, { active: true });
  document.querySelector(scanSelector).click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""


def _wait_for_script(driver: Any, script: str, *args: Any) -> None:
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.execute_script(script, *args))


def _open_signed_in(driver: Any, browser_name: str, core_base: str) -> None:
    open_panel(driver, browser_name)
    seed_session(driver, core_base)
    grant_host_permission(driver, core_base)
    driver.get(panel_url(browser_name))
    _wait_for_script(driver, "return !!document.querySelector('nav.tabs')")


def _assert_layout(driver: Any) -> None:
    layout = driver.execute_script(LAYOUT_SCRIPT)
    assert layout["overflow"] <= 0, (
        f"page scrolls sideways by {layout['overflow']}px at {VIEWPORT_WIDTH}px"
    )
    assert layout["headerCount"] > 0, f"no header controls found at {VIEWPORT_WIDTH}px"
    assert layout["headerRows"] <= 1, (
        f"header controls take {layout['headerRows']} rows at {VIEWPORT_WIDTH}px"
    )
    assert layout["tabCount"] == len(TAB_CONTENT), f"tab bar shows {layout['tabCount']} tabs"
    assert layout["cutTabs"] == [], f"tab labels cut: {layout['cutTabs']}"


def _prepare_viewport(driver: Any, browser_name: str, color_scheme: str) -> None:
    force_scheme(driver, browser_name, color_scheme)
    set_viewport(driver, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
@pytest.mark.parametrize("tab", list(TAB_CONTENT))
def test_tab_fits_360_pixels(
    browser_name: str,
    color_scheme: str,
    driver: Any,
    tab: str,
) -> None:
    tab_key, content_selector = TAB_CONTENT[tab]
    _prepare_viewport(driver, browser_name, color_scheme)
    routes = LIBRARY_ROUTES if tab == "library" else {}
    with stub_core(routes) as core_base:
        _open_signed_in(driver, browser_name, core_base)
        click_retrying_stale(driver, f"nav.tabs wa-tab.tab-{tab_key}")
        _wait_for_script(
            driver,
            "const el = document.querySelector(arguments[0]); return !!el && el.getBoundingClientRect().height > 0;",
            content_selector,
        )
        assert page_matches_scheme(driver, color_scheme), (
            f"{browser_name} page does not report prefers-color-scheme: {color_scheme}"
        )
        _assert_layout(driver)
        saved = save_shot(driver, f"tab-{tab}-{color_scheme}-{browser_name}-{VIEWPORT_WIDTH}")
    assert saved is None or saved.is_file(), f"no shot written for {tab}-{color_scheme}"


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_expanded_result_row_fits_360_pixels(
    browser_name: str,
    color_scheme: str,
    driver: Any,
    page_server: str,
) -> None:
    _prepare_viewport(driver, browser_name, color_scheme)
    driver.get(f"{page_server}{LESSON_PATH}")
    new_tab_keeping_scheme(driver, browser_name)
    open_panel(driver, browser_name)
    with stub_core(SCAN_ROUTES) as core_base:
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(panel_url(browser_name))
        _wait_for_script(
            driver, "return !!document.querySelector(arguments[0]);", SCAN_BUTTON_SELECTOR
        )
        reply = driver.execute_async_script(
            ACTIVATE_LESSON_AND_SCAN, LESSON_PATH, SCAN_BUTTON_SELECTOR
        )
        assert not (isinstance(reply, dict) and "error" in reply), reply
        _wait_for_script(
            driver, "return !!document.querySelector(arguments[0]);", CONCEPT_ROW_SELECTOR
        )
        click_retrying_stale(driver, TOGGLE_SELECTOR)
        _wait_for_script(driver, "return !!document.querySelector(arguments[0]);", DETAIL_SELECTOR)
        assert page_matches_scheme(driver, color_scheme), (
            f"{browser_name} page does not report prefers-color-scheme: {color_scheme}"
        )
        # The definition is the answer of the page point the row draws (graphView renderPoint), not a field of the detail.
        definition = driver.execute_script(
            "const point = document.querySelector(arguments[0]); return point ? point.textContent : null;",
            POINT_ANSWER_SELECTOR,
        )
        assert definition == DEFINITION_TEXT, f"definition shown as {definition!r}"
        # The More disclosure starts closed: open it so the claim source is on screen and in the picture.
        click_retrying_stale(driver, f"{DETAIL_MORE_SELECTOR} > summary")
        sources = driver.execute_script(SHOWN_SOURCES_SCRIPT, DETAIL_SOURCE_SELECTOR)
        assert GRAPH_CLAIM_SOURCE in sources, f"expanded row More section shows sources {sources!r}"
        _assert_layout(driver)
        saved = save_shot(driver, f"result-row-{color_scheme}-{browser_name}-{VIEWPORT_WIDTH}")
    assert saved is None or saved.is_file(), f"no shot written for result-row-{color_scheme}"
