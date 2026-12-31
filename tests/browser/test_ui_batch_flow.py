"""End-to-end browser flow over the shared controls, on the panel and on the sample page.

Panel part: the connected panel on the stub core, at 390 px and at a desktop width. The Courses tab sort row
is set to Name, Z to A (the rendered course titles are read back in order), then Topic (both selects are
read back); a list is opened by its title and one concept is removed; then the review row's three state
buttons mark that concept. Page part: the real extension on the hover page, scanned from the card; the block
menu of the scanned block has its three bulk state buttons, each one marks the concept; then the hover
tooltip of the concept has its three state buttons, each one marks the concept.

Runs once per browser (browser_name and driver params, see conftest.py); a missing browser or selenium
skips that case. Nothing here reaches beyond 127.0.0.1 (the stub core and the extension pages). Temp dirs
and browser profiles are removed by their fixtures.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import pytest

from browser.panel_page import (
    PANEL_WAIT_SECONDS,
    deep_click,
    deep_find,
    deep_click_collapsed_icon,
    deep_exists,
    panel_url,
)
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import NO_CONTENT, stub_core

WAIT_SECONDS = 10
WIDTHS = [(390, 844), (1280, 800)]
COURSE_TITLES = ["Linear algebra", "Analysis"]
LIST_ID = 3
LIST_NAME = "Week 1"
STUB_LISTS = [{"id": LIST_ID, "name": LIST_NAME, "item_count": 2}]
STUB_ITEMS = {
    "items": [
        {"concept_id": 1, "label": "Vectors", "topic_label": "Algebra"},
        {"concept_id": 2, "label": "Matrices", "topic_label": "Algebra"},
    ]
}
REMOVED_LINE = f"DELETE /v1/lists/{LIST_ID}/concepts/2"
# The Courses tab offers Name and Topic (COURSE_HIDDEN_KEYS hides added, viewed and relevance).
SORT_NAME = "name"
SORT_TOPIC = "topic"
SORT_ORDER = "inverse"
# Key and order are set in two separate script calls: the second change must not run before the first one has
# been drawn, or it sends the old key back with the new order.
SET_KEY_SCRIPT = """
const key = document.querySelector('.sort-row .sort-key');
key.value = arguments[0];
key.dispatchEvent(new Event('change', {bubbles: true}));
"""
SET_ORDER_SCRIPT = """
const order = document.querySelector('.sort-row .sort-order');
order.value = arguments[0];
order.dispatchEvent(new Event('change', {bubbles: true}));
"""
SORT_READ_ORDER_SCRIPT = "return document.querySelector('.sort-row .sort-order').dataset.order"
SORT_READ_SCRIPT = """
const key = document.querySelector('.sort-row .sort-key');
const order = document.querySelector('.sort-row .sort-order');
return {key: key.value, order: order.value, dataOrder: order.dataset.order};
"""
COURSE_TITLES_SCRIPT = (
    "return Array.from(document.querySelectorAll('ul.course-list li wa-card > span:first-child'))"
    ".map((el) => el.textContent.trim())"
)
STATE_ORDER = ["new", "learning", "known"]
CONCEPT_ID = 7
CONCEPT_LABEL = "Kata"
CONCEPT_WORD = "kata"
MARK_PATH = f"PUT /concepts/{CONCEPT_ID}/mark"
PANEL_TAB_SELECTOR = "nav.tabs wa-tab.tab-review"
PANEL_STATE_SELECTOR = ".review-row .review-menu .state-menu .state-button.state-{state}"
PAGE_PATH = "/hover.html"
SCAN_BUTTON_SELECTOR = "button.scan"
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
HL_SELECTOR = "span.hl"
TOOLTIP_SELECTOR = ".hl-hover-menu .state-menu .state-button.state-{state}"
BLOCK_SELECTOR = "[data-kata-block]"
BLOCK_MENU_SELECTOR = ".kata-block-menu"
BLOCK_STATE_SELECTOR = ".kata-block-menu .block-bulk .state-button.state-{state}"


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _present(selector: str) -> Callable[[Any], Any]:
    return lambda d: d.execute_script(f"return !!document.querySelector('{selector}')")


def _hover_then_click(driver: Any, wait: Any, hover_selector: str, button_selector: str) -> None:
    """Hover the element, then click the button the hover opened (deep, into shadow roots)."""
    from selenium.webdriver.common.action_chains import ActionChains

    target = wait.until(lambda d: deep_find(d, hover_selector))
    ActionChains(driver).move_to_element(target).perform()
    button = wait.until(lambda d: deep_find(d, button_selector))
    button.click()


def _sort(driver: Any, wait: Any, sort_key: str, order: str) -> dict[str, str]:
    """Set the sort row's key, then its order, and wait until the row shows both; return the row's state."""
    driver.execute_script(SET_KEY_SCRIPT, sort_key)
    wait.until(lambda d: d.execute_script(SORT_READ_SCRIPT)["key"] == sort_key)
    driver.execute_script(SET_ORDER_SCRIPT, order)
    wait.until(lambda d: d.execute_script(SORT_READ_ORDER_SCRIPT) == order)
    return driver.execute_script(SORT_READ_SCRIPT)


def _mark_states(bodies: list[str], received: list[str]) -> list[str]:
    """The state of each concept mark PUT, in request order."""
    return [json.loads(body)["state"] for line, body in zip(received, bodies) if line == MARK_PATH]


def _concept_routes() -> dict[str, Any]:
    # The review tab reads the marks and lists the concept; the mark PUT answers with the saved row.
    mark = {
        "concept_id": CONCEPT_ID,
        "label": CONCEPT_LABEL,
        "state": "new",
        "created_at": "",
        "updated_at": "",
        "evidence": "",
    }
    concept = {
        "concept_id": CONCEPT_ID,
        "label": CONCEPT_LABEL,
        "state": "new",
        "added_at": "",
        "last_viewed_at": None,
        "relevance": 0,
    }
    return {
        "/concepts/marks": [mark],
        "/v1/review/concepts": [concept],
        f"/concepts/{CONCEPT_ID}/mark": {**mark},
    }


def _panel_flow(driver: Any, browser_name: str, width: int, height: int) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, width, height)
    courses = [
        {
            "id": index + 1,
            "title": title,
            "status": "ready",
            "version": 1,
            "concept_ids": [],
            "open_url": "about:blank",
            "has_exam": False,
        }
        for index, title in enumerate(COURSE_TITLES)
    ]
    routes: dict[str, Any] = {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        # The sort row renders only when a course exists, so two courses are served.
        "/v1/courses": {"items": courses, "limit": 5, "total": len(courses)},
        "/v1/lists": STUB_LISTS,
        f"/v1/lists/{LIST_ID}/items": STUB_ITEMS,
        f"/v1/lists/{LIST_ID}/concepts/2": NO_CONTENT,
        **_concept_routes(),
    }
    received: list[str] = []
    bodies: list[str] = []
    with stub_core(routes, received, bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(_present("nav.tabs"))
        _click(driver, "nav.tabs wa-tab.tab-tracks")
        wait.until(_present(".sort-row .sort-key"))
        # Name, Z to A: the rendered titles come back in inverse title order.
        state = _sort(driver, wait, SORT_NAME, SORT_ORDER)
        assert state == {"key": SORT_NAME, "order": SORT_ORDER, "dataOrder": SORT_ORDER}, state
        wait.until(
            lambda d: d.execute_script(COURSE_TITLES_SCRIPT) == sorted(COURSE_TITLES, reverse=True)
        )
        # The Library tab (review) sorts the concepts first: an open list would hide the sort row, so lists come after.
        _click(driver, PANEL_TAB_SELECTOR)
        # The Goals sort row stays in the DOM until the tab switch draws: wait for the Library toolbar's own row.
        wait.until(_present(".review-toolbar .sort-row .sort-key"))
        _sort(driver, wait, SORT_NAME, SORT_ORDER)
        state = _sort(driver, wait, SORT_TOPIC, SORT_ORDER)
        assert state == {"key": SORT_TOPIC, "order": SORT_ORDER, "dataOrder": SORT_ORDER}, state
        for index, state_name in enumerate(STATE_ORDER, start=1):
            wait.until(_present(PANEL_STATE_SELECTOR.format(state=state_name)))
            _click(driver, PANEL_STATE_SELECTOR.format(state=state_name))
            wait.until(lambda _, n=index: received.count(MARK_PATH) == n)
        # Then the list on the same Library tab: its title opens the list, one concept is removed.
        wait.until(_present("section.lists-section button.list-title"))
        _click(driver, "section.lists-section button.list-title")
        wait.until(_present("ul.concepts li.concept"))
        _click(driver, "ul.concepts li.concept:nth-child(2) .remove")
        wait.until(lambda _: REMOVED_LINE in received)
    assert REMOVED_LINE in received
    assert _mark_states(bodies, received) == STATE_ORDER


@pytest.mark.parametrize("width,height", WIDTHS)
def test_panel_sort_open_list_and_remove_item(
    browser_name: str, driver: Any, width: int, height: int
) -> None:
    _panel_flow(driver, browser_name, width, height)


@pytest.mark.parametrize("width,height", WIDTHS)
def test_page_tooltip_card_state_button_marks_concept(
    driver: Any, page_server: str, width: int, height: int
) -> None:
    # The driver fixture skips first when selenium is missing, so this import is reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    routes: dict[str, Any] = {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        "/scan/classification": {
            "area_id": 2,
            "topic_id": 3,
            "area": "net",
            "topic": "tcp",
            "candidates": [],
        },
        "/jobs": {"id": 1},
        "/jobs/1": {
            "status": "done",
            "topic": {"id": 3, "category": "net", "label": "tcp"},
            "known": False,
            "output": {
                "blocks": [
                    {
                        "blockId": 0,
                        "concepts": [
                            {
                                "word": "kata",
                                "conceptId": CONCEPT_ID,
                                "label": CONCEPT_LABEL,
                                "definition": "a practised form",
                                "state": "new",
                                "candidates": [],
                            }
                        ],
                    }
                ]
            },
        },
        **_concept_routes(),
    }
    received: list[str] = []
    bodies: list[str] = []
    with stub_core(routes, received, bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{PAGE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        # Scan the page from the card: open the pinned card, then its Scan button.
        wait.until(lambda d: deep_exists(d, PIN_BUTTON_SELECTOR))
        deep_click_collapsed_icon(driver, PIN_BUTTON_SELECTOR)
        wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
        wait.until(_present(HL_SELECTOR))
        # The scanned concept is listed: its highlight carries the concept word.
        listed = driver.execute_script(
            f"return document.querySelector('{HL_SELECTOR}').textContent"
        )
        assert CONCEPT_WORD in listed.lower(), listed
        # Block menu: hovering the scanned block opens the block menu; each bulk state button marks the concept.
        # The menu lives in the overlay shadow root, so the buttons are clicked with the deep script click.
        from selenium.webdriver.common.action_chains import ActionChains

        block = wait.until(lambda d: deep_find(d, BLOCK_SELECTOR))
        ActionChains(driver).move_to_element(block).perform()
        wait.until(lambda d: deep_exists(d, BLOCK_MENU_SELECTOR))
        for index, state_name in enumerate(STATE_ORDER, start=1):
            selector = BLOCK_STATE_SELECTOR.format(state=state_name)
            wait.until(lambda _, s=selector: deep_click(_, s))
            wait.until(lambda _, n=index: received.count(MARK_PATH) == n)
        # Hover tooltip: hovering the highlight opens the concept's hover menu; each state button marks the concept.
        # The menu closes when the pointer leaves, so each click hovers the highlight again first.
        for index, state_name in enumerate(STATE_ORDER, start=1):
            offset = index + len(STATE_ORDER)
            _hover_then_click(driver, wait, HL_SELECTOR, TOOLTIP_SELECTOR.format(state=state_name))
            wait.until(lambda _, n=offset: received.count(MARK_PATH) == n)
    assert _mark_states(bodies, received) == STATE_ORDER * 2
