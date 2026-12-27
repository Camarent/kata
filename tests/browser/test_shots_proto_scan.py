"""Prototype shots of the scan screens: scan results, review, the floating scan card and summary card.

Each setup drives the real built extension (no injected DOM) to one screen, then shoot_widths saves it at
every size and colour scheme of shot_screens.json, named by its inventory id. Sample names come from
proto_seed. Without KATA_BROWSER_SHOTS_DIR the shoot calls write nothing.
"""

from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from typing import Any

import pytest

from browser.panel_page import (
    PANEL_WAIT_SECONDS,
    deep_exists,
    deep_find,
    force_scheme,
    new_tab_keeping_scheme,
    open_panel,
    page_matches_scheme,
    panel_url,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import GRAPH_CLAIM_SOURCE, StatusReply, claim_page, graph_routes, stub_core
from browser.waits import wait_until
from tests.browser.proto_seed import AREAS, CONCEPT_BY_ID
from tests.browser.proto_shots import (
    assert_group_ids_covered,
    assert_selector_inside_window,
    shoot_widths,
)
from tests.browser.shots import load_shot_plan, set_viewport

LESSON_PATH = "/lesson.html"
FLOAT_PATH = "/float.html"
# Ids from the screen inventory (extension/tests/fixtures/screen-inventory.json) that this file shoots or
# lists as unreachable: every one is in exactly one of SCREEN_SETUPS and UNREACHABLE.
GROUP_IDS = frozenset(
    {
        "scan-results",
        "summary-panel",
        "review",
        "card-scan",
        "card-summary",
        "card-scan-done",
        "card-summary-filled",
        "card-summary-failed",
    }
)

TABS_SELECTOR = "nav.tabs"
REVIEW_TAB_SELECTOR = "nav.tabs wa-tab.tab-review"
REVIEW_SCREEN_SELECTOR = ".review-toolbar"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
SCAN_GRAPH_POINT_SELECTOR = "section.scan-results li.graph-point"
ACTIVATE_LESSON_AND_SCAN = """
const done = arguments[arguments.length - 1];
const lessonPath = arguments[0];
(async () => {
  const tabs = await chrome.tabs.query({});
  const lesson = tabs.find((tab) => tab.url && tab.url.endsWith(lessonPath));
  if (!lesson) throw new Error("lesson tab not found");
  await chrome.tabs.update(lesson.id, { active: true });
  document.querySelector("section.scan-results button.scan-page").click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
# Make the panel tab the active one again. The scan above activated the lesson tab; while the panel tab stays
# in the background its window.innerWidth/innerHeight do not track window resizes, so a later set_viewport
# reads a stale inner size and computes an out-of-range outer size.
REACTIVATE_PANEL_TAB = """
const done = arguments[arguments.length - 1];
chrome.tabs.getCurrent()
  .then((tab) => chrome.tabs.update(tab.id, { active: true }))
  .then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
MASCOT_SELECTOR = ".kata-float .pinwrap .pinbtn"
CARD_MAIN_SELECTOR = ".card-main"
CARD_SCAN_BUTTON_SELECTOR = ".card-main .scan"
CARD_SUMMARY_BUTTON_SELECTOR = ".card-main .summary"
CARD_SCAN_SELECTOR = ".card-scan .status.scanning"
CARD_SCAN_DONE_SELECTOR = ".card-scan .status.done"
CARD_SCAN_BACK_SELECTOR = ".card-scan .back"
CARD_SUMMARY_SELECTOR = ".card-summary"
CARD_SUMMARY_TEXT_SELECTOR = ".card-summary .page-text"

# The sample concept and topic of the scan: a stub core answers the chunk index as the block id.
SAMPLE_CONCEPT = CONCEPT_BY_ID["syn"]
SAMPLE_TOPIC_NAME = AREAS[0].topics[0].name
DONE_ROUTES: dict[str, Any] = {
    "/scan/classification": {
        "area_id": 1,
        "topic_id": 1,
        "area": AREAS[0].name,
        "topic": SAMPLE_TOPIC_NAME,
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
                            "word": SAMPLE_CONCEPT.label,
                            "conceptId": 7,
                            "label": SAMPLE_TOPIC_NAME,
                            "definition": SAMPLE_CONCEPT.label,
                            "state": SAMPLE_CONCEPT.state,
                            "candidates": [],
                        }
                    ],
                }
            ]
        },
    },
    # The graph view of the scanned page: one claim point, so the scan results screen draws the graph.
    **graph_routes([], claim_page(GRAPH_CLAIM_SOURCE), 0, {}),
}
# The card's summary request (POST /summary) answers with the page summary text: the filled summary screen.
SUMMARY_ROUTES: dict[str, Any] = {
    **DONE_ROUTES,
    "/summary": {"summary": "A short summary of the sample page."},
}
RUNNING_ROUTES: dict[str, Any] = {"/jobs": {"id": 1}, "/jobs/1": {"status": "running"}}
# The summary request is refused with 413 too_large: the card's summary shows the failure text in .card-summary .error.
SUMMARY_FAILED_ROUTES: dict[str, Any] = {
    **DONE_ROUTES,
    "/summary": StatusReply(413, {"detail": {"code": "too_large"}}),
}
CARD_SUMMARY_ERROR_SELECTOR = ".card-summary .error"
# Per screen: the failure message and the card's button that must lie inside the window at every shot size.
INSIDE_WINDOW: dict[str, tuple[str, ...]] = {
    "card-summary-failed": (CARD_SUMMARY_ERROR_SELECTOR, ".card-summary .open-in-panel"),
}
# The review tab loads the concept marks (one sample concept), checks them against the lesson and orders them
# through the review concept list (backend.review always sends the sort choice); without the marks the tab does
# not switch, and without a check result no review row (and no toolbar) is drawn.
REVIEW_ROUTES: dict[str, Any] = {
    "/concepts/marks": [
        {
            "concept_id": 7,
            "label": SAMPLE_CONCEPT.label,
            "state": SAMPLE_CONCEPT.state,
            "evidence": "",
            "created_at": "",
            "updated_at": "",
        }
    ],
    "/lesson-check": {
        "results": [
            {
                "concept_id": 7,
                "label": SAMPLE_CONCEPT.label,
                "state": SAMPLE_CONCEPT.state,
                "source": "",
                "evidence": "",
            }
        ]
    },
    "/v1/review/concepts": [
        {
            "concept_id": 7,
            "label": SAMPLE_CONCEPT.label,
            "state": SAMPLE_CONCEPT.state,
            "added_at": "",
            "last_viewed_at": None,
            "relevance": 0,
        }
    ],
}

PLAN = load_shot_plan()


def _wait_for(driver: Any, css: str) -> None:
    """Wait until an element matching css exists in the light DOM or an open shadow root."""
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_exists(d, css))


def _click(driver: Any, css: str) -> None:
    """Click the element matching css, in the light DOM or an open shadow root; it must exist."""
    element = deep_find(driver, css)
    assert element is not None, f"no element matches {css}"
    element.click()


@contextmanager
def _scan_results(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    """Signed-in panel with a finished scan from the lesson tab; yields once the graph point is drawn."""
    from selenium.webdriver.support.ui import WebDriverWait

    received: list[str] = []
    driver.get(f"{page_server}{LESSON_PATH}")
    new_tab_keeping_scheme(driver, browser_name)
    open_panel(driver, browser_name)
    with stub_core(DONE_ROUTES, received) as core_base:
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(panel_url(browser_name))
        _wait_for(driver, SCAN_BUTTON_SELECTOR)
        reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, LESSON_PATH)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        WebDriverWait(driver, PANEL_WAIT_SECONDS).until(
            lambda _d: any(request.endswith("/jobs/1") for request in received)
        )
        _wait_for(driver, SCAN_GRAPH_POINT_SELECTOR)
        reply = driver.execute_async_script(REACTIVATE_PANEL_TAB)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        yield


@contextmanager
def _review(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    """Signed-in panel with the review tab opened."""
    with stub_core(REVIEW_ROUTES) as core_base:
        open_panel(driver, browser_name)
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(panel_url(browser_name))
        _wait_for(driver, TABS_SELECTOR)
        driver.find_element("css selector", REVIEW_TAB_SELECTOR).click()
        _wait_for(driver, REVIEW_SCREEN_SELECTOR)
        yield


@contextmanager
def _float_card(
    driver: Any, browser_name: str, page_server: str, routes: dict[str, Any]
) -> Generator[None]:
    """Signed-in floating pin with its card open on the lesson page; the stub core answers with routes."""
    open_panel(driver, browser_name)
    with stub_core(routes) as core_base:
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(f"{page_server}{FLOAT_PATH}")
        _wait_for(driver, MASCOT_SELECTOR)
        _click(driver, MASCOT_SELECTOR)
        _wait_for(driver, CARD_MAIN_SELECTOR)
        yield


@contextmanager
def _card_scan(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    """The floating card while a scan runs: the card's scan button starts it, the status reads scanning."""
    with _float_card(driver, browser_name, page_server, RUNNING_ROUTES):
        _click(driver, CARD_SCAN_BUTTON_SELECTOR)
        _wait_for(driver, CARD_SCAN_SELECTOR)
        yield


@contextmanager
def _scanned_card(
    driver: Any, browser_name: str, page_server: str, routes: dict[str, Any]
) -> Generator[None]:
    """The floating card after a finished scan: the status reads done."""
    with _float_card(driver, browser_name, page_server, routes):
        _click(driver, CARD_SCAN_BUTTON_SELECTOR)
        _wait_for(driver, CARD_SCAN_DONE_SELECTOR)
        yield


@contextmanager
def _card_scan_done(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    """The floating card after a finished scan: the status reads done."""
    with _scanned_card(driver, browser_name, page_server, DONE_ROUTES):
        yield


@contextmanager
def _card_summary(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    """The floating card's summary screen, opened from the card's summary button."""
    with _float_card(driver, browser_name, page_server, DONE_ROUTES):
        _click(driver, CARD_SUMMARY_BUTTON_SELECTOR)
        _wait_for(driver, CARD_SUMMARY_SELECTOR)
        yield


@contextmanager
def _card_summary_failed(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    """The floating card's summary screen after the summary request fails: the core refuses the text as too large."""
    with _float_card(driver, browser_name, page_server, SUMMARY_FAILED_ROUTES):
        _click(driver, CARD_SUMMARY_BUTTON_SELECTOR)
        _wait_for(driver, CARD_SUMMARY_ERROR_SELECTOR)
        yield


@contextmanager
def _card_summary_filled(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    """The floating card's summary screen with the topics of a finished scan."""
    with _scanned_card(driver, browser_name, page_server, SUMMARY_ROUTES):
        _click(driver, CARD_SCAN_BACK_SELECTOR)
        _wait_for(driver, CARD_MAIN_SELECTOR)
        _click(driver, CARD_SUMMARY_BUTTON_SELECTOR)
        _wait_for(driver, CARD_SUMMARY_TEXT_SELECTOR)
        yield


# One setup per reachable inventory id. A setup yields once its screen is drawn in the real extension.
SCREEN_SETUPS: dict[str, Any] = {
    "scan-results": _scan_results,
    "review": _review,
    "card-scan": _card_scan,
    "card-scan-done": _card_scan_done,
    "card-summary": _card_summary,
    "card-summary-filled": _card_summary_filled,
    "card-summary-failed": _card_summary_failed,
}
# Inventory ids the built extension cannot reach, with the caller chain traced. The reason names the gap.
UNREACHABLE: dict[str, str] = {
    "summary-panel": (
        "no route: extension/src/ui/panel/summaryPanel.ts renderSummaryPanel is registered in the screens "
        "registry only; no src caller calls routeScreen('summary-panel') or drawScreen('summary-panel')"
    ),
}


def test_group_ids_are_covered() -> None:
    # Each group id is shot or listed unreachable, never both and never neither.
    assert_group_ids_covered(SCREEN_SETUPS, UNREACHABLE, GROUP_IDS)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", sorted(SCREEN_SETUPS))
def test_proto_scan_shot(
    browser_name: str,
    color_scheme: str,
    screen: str,
    driver: Any,
    page_server: str,
) -> None:
    force_scheme(driver, browser_name, color_scheme)
    # The window must hold a size before a setup opens its tab: a new tab after the first resize fails (set_viewport).
    width, height = PLAN.sizes[-1]
    set_viewport(driver, width, height)
    prepared: list[str] = []

    def prepare() -> None:
        prepared.append(screen)
        for inside in INSIDE_WINDOW.get(screen, ()):
            assert_selector_inside_window(driver, inside)

    with SCREEN_SETUPS[screen](driver, browser_name, page_server):
        assert page_matches_scheme(driver, color_scheme), (
            f"{browser_name} page does not report prefers-color-scheme: {color_scheme}"
        )
        shoot_widths(driver, screen, color_scheme, browser_name, prepare)
    assert prepared == [screen] * len(PLAN.sizes), f"{screen}: shot {len(prepared)} sizes"
