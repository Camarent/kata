"""Browser proof: every on-page surface of the built extension renders with a background, and no unlisted surface is mounted.

The built extension runs on tests/browser/pages/page_marks.html against the stub core. Each row of SURFACES
reaches one surface by real user steps (scan, hover, click, scroll-free page edits) and names the selector that
finds it. The test then reads the computed background of that element: a transparent background means the
surface lost its stylesheet (CARD_RULES_CSS is the overlay rule set). A second check reads the top-level
children of the overlay shadow roots and fails when one matches no row of the table, so a new surface must
be added to the table. The exam unreadable notice is reached on exam_unreadable.html, the only page that
triggers it. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import pytest

from browser.panel_page import (
    OVERLAY_HOST_SELECTOR,
    deep_click,
    deep_click_collapsed_icon,
    deep_exists,
    deep_find,
    open_header_menu,
    open_panel,
    panel_url,
)
from browser.signed_in import grant_host_permission, seed_rescan_limit, seed_session
from browser.stub_core import stub_core

PAGE_PATH = "/page_marks.html"
UNREADABLE_PAGE_PATH = "/exam_unreadable.html"
WAIT_SECONDS = 10
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
SCAN_BUTTON_SELECTOR = "button.scan"
HL_SELECTOR = "span.hl"
BLOCK_SELECTOR = "[data-kata-block]"
HOVER_MENU_SELECTOR = ".hl-hover-menu"
# The word menu and the which-one list paint on their visible popover (cardCss.ts .kata-popover), not on the
# inner list: the inner list sits in the popover's own host shadow root, so the popover is matched by its state.
VISIBLE_POPOVER_SELECTOR = ".kata-popover:not([hidden])"
NOT_THIS_MEANING_SELECTOR = ".hl-hover-menu .not-this-meaning"
WHICH_ONE_SELECTOR = ".hl-which-one"
BLOCK_MENU_SELECTOR = ".kata-block-menu"
ADD_ALL_SELECTOR = ".kata-block-menu .block-add-list"
PICKER_SELECTOR = ".list-picker"
IMAGE_SELECTOR = "#pic"
IMAGE_PIN_SELECTOR = ".kata-image-pin"
IMAGE_MENU_SELECTOR = ".kata-image-pin-menu"
QUIZ_PIN_SELECTOR = ".kata-quiz-pin"
PAGE_CHANGED_SELECTOR = ".page-changed"
PIN_EXPANDED_SCREEN = ".kata-float[data-screen='pin']"
PIN_COLLAPSED_SCREEN = ".kata-float[data-screen='pin-collapsed']"
EXPANDED_PIN_SELECTOR = ".kata-float .pinwrap"
COLLAPSED_PIN_SELECTOR = ".kata-float .pinhandle"
COLLAPSE_BUTTON_SELECTOR = ".kata-float .x"
CARD_MAIN_SELECTOR = ".card-main"
SCAN_CARD_SELECTOR = ".card-scan"
UNREADABLE_SELECTOR = "#kata-exam-unreadable"
SWITCH_SELECTOR = "wa-switch.exam-mode-switch"
START_REQUEST = "POST /exam-mode/sessions"
EXISTS_SCRIPT = "return !!document.querySelector(arguments[0])"
BACKGROUND_SCRIPT = "return getComputedStyle(arguments[0]).backgroundColor"
# Backgrounds that paint nothing: a surface that reads one of these lost its stylesheet.
TRANSPARENT_BACKGROUNDS = ("rgba(0, 0, 0, 0)", "transparent")
# Top-level children of an overlay shadow root that count as surfaces: visible (has a box), not the injected
# stylesheet, not a wrapper around an extension shadow host (data-kata-own; its surface is checked through its
# own row), and matching no SURFACES row. The script returns the outer HTML of each such child.
UNLISTED_CHILDREN_SCRIPT = """
const [children, selectors] = arguments;
return children
  .filter((el) => el.parentNode.nodeType === 11 && el.tagName !== 'STYLE')
  .filter((el) => el.getBoundingClientRect().height > 0)
  .filter((el) => !el.hasAttribute('data-kata-own') && el.querySelector('[data-kata-own]') === null)
  .filter((el) => !selectors.some((s) => el.matches(s) || el.querySelector(s) !== null))
  .map((el) => el.outerHTML.slice(0, 120));
"""
# The DOM edit the page-changed prompt watches for: a new text each poll, so the page hash changes.
PAGE_EDIT_SCRIPT = """
window.__kataEdits = (window.__kataEdits || 0) + 1;
const paragraph = document.querySelector('#lesson p');
paragraph.textContent = 'Chlorophyll absorbs light, edit ' + window.__kataEdits + '.';
"""
SAMPLE_CONCEPT_ID = 7
SECOND_CONCEPT_ID = 8
CANDIDATE_IDS = (9, 10)
LIST_ID = 1
# The core answers the chunk index as the block id; page_marks.html's first paragraph group is chunk 0.
BLOCK_IDS = [0]


@dataclass(frozen=True, slots=True)
class Ctx:
    """What a surface setup drives: the browser, its wait, the page server, the stub core's received requests."""

    driver: Any
    wait: Any
    browser_name: str
    page_server: str
    received: list[str]


def _concept(concept_id: int, word: str, candidates: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "word": word,
        "conceptId": concept_id,
        "label": word,
        "definition": f"{word} in plants",
        "state": "new",
        "candidates": candidates,
    }


def _stub_routes() -> dict[str, Any]:
    candidates = [
        {"conceptId": CANDIDATE_IDS[0], "label": "Sugar"},
        {"conceptId": CANDIDATE_IDS[1], "label": "Light"},
    ]
    concepts = [
        _concept(SAMPLE_CONCEPT_ID, "Photosynthesis", candidates),
        _concept(SECOND_CONCEPT_ID, "Chlorophyll", []),
    ]
    blocks = [{"blockId": block_id, "concepts": concepts} for block_id in BLOCK_IDS]
    done = {
        "status": "done",
        "topic": {"id": 3, "category": "bio", "label": "plants"},
        "known": False,
    }
    lists = [{"id": LIST_ID, "name": "Biology", "item_count": 0}]
    session = _exam_session()
    return {
        "/scan/classification": {
            "area_id": 2,
            "topic_id": 3,
            "area": "bio",
            "topic": "plants",
            "candidates": [],
        },
        "/jobs": {"id": 1},
        "/jobs/1": {**done, "output": {"blocks": blocks}},
        "/v1/lists": lists,
        "/exam-mode/sessions": session,
    }


def _exam_session() -> dict[str, Any]:
    # Timestamps follow the clock: the extension ends a session idle past idle_timeout_seconds.
    now = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "id": 1,
        "site_host": "127.0.0.1",
        "started_at": now,
        "last_activity_at": now,
        "ended_at": None,
        "end_reason": None,
        "result_date": None,
        "passed": None,
        "score": None,
        "picked_topic_ids": [],
        "idle_timeout_seconds": 600,
    }


def _move_to(driver: Any, selector: str) -> None:
    """Move the pointer onto the first element matching selector, in the light DOM or a shadow root."""
    from selenium.webdriver.common.action_chains import ActionChains

    element = deep_find(driver, selector)
    assert element is not None, f"no element matches {selector}"
    ActionChains(driver).move_to_element(element).perform()


def _open_card(driver: Any) -> bool:
    """Click the collapsed pin icon, then report whether the card's Scan button is there."""
    deep_click_collapsed_icon(driver, PIN_BUTTON_SELECTOR)
    return deep_exists(driver, SCAN_BUTTON_SELECTOR)


def _scan_page(ctx: Ctx) -> None:
    """Load the page, scan it from the card and wait for the highlighted word."""
    ctx.driver.get(f"{ctx.page_server}{PAGE_PATH}")
    ctx.wait.until(lambda d: _open_card(d))
    ctx.wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
    ctx.wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, HL_SELECTOR))


def _hover_mark(ctx: Ctx) -> None:
    _scan_page(ctx)
    _move_to(ctx.driver, HL_SELECTOR)


def _reach_mark(ctx: Ctx) -> None:
    _scan_page(ctx)


def _reach_scan_card(ctx: Ctx) -> None:
    # The scan card stays open after the scan: the card placed beside the pin shows its result.
    _scan_page(ctx)
    ctx.wait.until(lambda d: deep_exists(d, SCAN_CARD_SELECTOR))


def _reach_word_menu(ctx: Ctx) -> None:
    _hover_mark(ctx)
    ctx.wait.until(lambda d: deep_exists(d, HOVER_MENU_SELECTOR))


def _reach_which_one(ctx: Ctx) -> None:
    _hover_mark(ctx)
    ctx.wait.until(lambda d: deep_click(d, NOT_THIS_MEANING_SELECTOR))
    ctx.wait.until(lambda d: deep_exists(d, WHICH_ONE_SELECTOR))


def _reach_block_menu(ctx: Ctx) -> None:
    _scan_page(ctx)
    _move_to(ctx.driver, BLOCK_SELECTOR)
    ctx.wait.until(lambda d: deep_exists(d, BLOCK_MENU_SELECTOR))


def _reach_list_picker(ctx: Ctx) -> None:
    _scan_page(ctx)
    _move_to(ctx.driver, BLOCK_SELECTOR)
    ctx.wait.until(lambda d: deep_click(d, ADD_ALL_SELECTOR))
    ctx.wait.until(lambda d: deep_exists(d, PICKER_SELECTOR))


def _reach_image_pin(ctx: Ctx) -> None:
    ctx.driver.get(f"{ctx.page_server}{PAGE_PATH}")
    ctx.wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, IMAGE_SELECTOR))
    _move_to(ctx.driver, IMAGE_SELECTOR)
    ctx.wait.until(lambda d: deep_exists(d, IMAGE_PIN_SELECTOR))


def _reach_image_menu(ctx: Ctx) -> None:
    _reach_image_pin(ctx)
    _move_to(ctx.driver, IMAGE_PIN_SELECTOR)
    ctx.wait.until(lambda d: deep_exists(d, IMAGE_MENU_SELECTOR))


def _reach_quiz_pin(ctx: Ctx) -> None:
    _scan_page(ctx)
    ctx.wait.until(lambda d: deep_exists(d, QUIZ_PIN_SELECTOR))


def _reach_page_changed(ctx: Ctx) -> None:
    # A one-part edit stays within the default limit: the limit is 0 so the edit waits for the prompt.
    seed_rescan_limit(ctx.driver, 0)
    _scan_page(ctx)
    # The page is watched once its scan is done: edit it once, then wait for the prompt (each edit restarts the debounce).
    ctx.wait.until(lambda _: any(request.endswith("/jobs/1") for request in ctx.received))
    ctx.driver.execute_script(PAGE_EDIT_SCRIPT)
    ctx.wait.until(lambda d: deep_exists(d, PAGE_CHANGED_SELECTOR))


def _reach_expanded_pin(ctx: Ctx) -> None:
    ctx.driver.get(f"{ctx.page_server}{PAGE_PATH}")
    ctx.wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SCREEN))
    ctx.wait.until(lambda d: deep_exists(d, EXPANDED_PIN_SELECTOR))


def _reach_collapsed_pin(ctx: Ctx) -> None:
    ctx.driver.get(f"{ctx.page_server}{PAGE_PATH}")
    ctx.wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SCREEN))
    # A click can land before the pin is wired, so the collapse button is clicked until the screen changes.
    ctx.wait.until(
        lambda d: deep_exists(d, PIN_COLLAPSED_SCREEN) or deep_click(d, COLLAPSE_BUTTON_SELECTOR)
    )
    ctx.wait.until(lambda d: deep_exists(d, COLLAPSED_PIN_SELECTOR))


def _reach_main_card(ctx: Ctx) -> None:
    ctx.driver.get(f"{ctx.page_server}{PAGE_PATH}")
    ctx.wait.until(lambda d: _open_card(d))
    ctx.wait.until(lambda d: deep_exists(d, CARD_MAIN_SELECTOR))


def _reach_exam_unreadable(ctx: Ctx) -> None:
    """Turn exam mode on from the panel, then open the page whose answers the reader cannot read."""
    ctx.driver.get(panel_url(ctx.browser_name))
    ctx.wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SWITCH_SELECTOR))
    open_header_menu(ctx.driver)
    is_on = ctx.driver.execute_script(
        "const s = document.querySelector(arguments[0]); return s.checked === true || s.hasAttribute('checked');",
        SWITCH_SELECTOR,
    )
    if not is_on:
        before = ctx.received.count(START_REQUEST)
        ctx.driver.execute_script("document.querySelector(arguments[0]).click()", SWITCH_SELECTOR)
        ctx.wait.until(lambda _: ctx.received.count(START_REQUEST) > before)
    ctx.driver.get(f"{ctx.page_server}{UNREADABLE_PAGE_PATH}")
    ctx.wait.until(lambda d: deep_exists(d, UNREADABLE_SELECTOR))


# One row per on-page surface: the name, the selector that finds it, and the steps that reach it.
SURFACES: dict[str, tuple[str, Callable[[Ctx], None]]] = {
    "mark": (HL_SELECTOR, _reach_mark),
    "scan card": (SCAN_CARD_SELECTOR, _reach_scan_card),
    "word menu": (VISIBLE_POPOVER_SELECTOR, _reach_word_menu),
    "which-one list": (VISIBLE_POPOVER_SELECTOR, _reach_which_one),
    "block menu": (BLOCK_MENU_SELECTOR, _reach_block_menu),
    "list picker": (PICKER_SELECTOR, _reach_list_picker),
    "image pin": (IMAGE_PIN_SELECTOR, _reach_image_pin),
    "image menu": (IMAGE_MENU_SELECTOR, _reach_image_menu),
    "section quiz pin": (QUIZ_PIN_SELECTOR, _reach_quiz_pin),
    "page-changed prompt": (PAGE_CHANGED_SELECTOR, _reach_page_changed),
    "expanded pin": (EXPANDED_PIN_SELECTOR, _reach_expanded_pin),
    "collapsed pin": (COLLAPSED_PIN_SELECTOR, _reach_collapsed_pin),
    "main card": (CARD_MAIN_SELECTOR, _reach_main_card),
    "exam unreadable notice": (UNREADABLE_SELECTOR, _reach_exam_unreadable),
}
TABLE_SELECTORS = [selector for selector, _ in SURFACES.values()]


def _unlisted_overlay_children(driver: Any) -> list[str]:
    """Outer HTML of each top-level overlay shadow child that matches no SURFACES row (empty when all are listed)."""
    from selenium.common.exceptions import NoSuchShadowRootException

    unlisted: list[str] = []
    for host in driver.find_elements("css selector", OVERLAY_HOST_SELECTOR):
        try:
            root = host.shadow_root
        except (
            NoSuchShadowRootException
        ):  # a host without an open shadow root has no children to check
            continue
        children = root.find_elements("css selector", "*")
        unlisted.extend(
            driver.execute_script(UNLISTED_CHILDREN_SCRIPT, children, TABLE_SELECTORS) or []
        )
    return unlisted


@pytest.mark.parametrize("surface", sorted(SURFACES))
def test_on_page_surface_has_background(
    driver: Any, page_server: str, browser_name: str, surface: str
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.common.exceptions import StaleElementReferenceException, TimeoutException
    from selenium.webdriver.support.ui import WebDriverWait

    selector, reach = SURFACES[surface]
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(_stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        ctx = Ctx(driver, WebDriverWait(driver, WAIT_SECONDS), browser_name, page_server, received)
        reach(ctx)
        # A surface that re-renders (the list picker: loading, then ready) can be replaced between two WebDriver
        # calls, so the lookup and the style read poll until one pass reads the same element.
        background = WebDriverWait(
            driver, WAIT_SECONDS, ignored_exceptions=[StaleElementReferenceException]
        ).until(
            lambda d: (
                (element := deep_find(d, selector)) is not None
                and d.execute_script(BACKGROUND_SCRIPT, element)
            ),
            f"{surface} is not on the page after its steps: {selector}",
        )
        assert background not in TRANSPARENT_BACKGROUNDS, (
            f"{surface} {selector} has no background: {background}"
        )
        # A surface that re-renders stales the WebDriver references: the check then polls again, as deep_find does.
        unlisted: list[str] = ["not checked"]

        def no_unlisted_child(d: Any) -> bool:
            nonlocal unlisted
            try:
                unlisted = _unlisted_overlay_children(d)
            except StaleElementReferenceException:
                return False
            return unlisted == []

        try:
            ctx.wait.until(no_unlisted_child)
        except TimeoutException:
            pass
        assert unlisted == [], f"{surface}: overlay children matching no SURFACES row: {unlisted}"
