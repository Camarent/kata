"""Prototype shots: one built shot per page overlay screen, at every size and colour scheme of the shot plan.

The six overlay ids of the screen inventory (GROUP_IDS) each have a setup in SCREEN_SETUPS. A setup drives
the built content script on a tests/browser/pages page (no overlay DOM is injected) and waits for an element
only that overlay has. Each id is shot through shoot_widths, so it is saved as <id>-<scheme>-<browser>-<width>.png
when KATA_BROWSER_SHOTS_DIR is set. Names and labels come from proto_seed. UNREACHABLE lists ids with no route
to the overlay; it is empty because every overlay is reached from the sample pages: the hover menu and the
which-one list from a hovered word, the block menu and the list picker from a hovered block, the quiz pin on the
scanned page, and the image pin menu from the image on sample.html. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest

from browser.panel_page import deep_click, deep_click_collapsed_icon, deep_exists, deep_find
from tests.browser.proto_seed import CONCEPT_BY_ID, LIST_NAMES
from tests.browser.scan_e2e_support import CONCEPT_NAMES
from tests.browser.proto_shots import (
    assert_group_ids_covered,
    assert_selector_inside_window,
    shoot_widths,
    signed_in_panel,
)
from tests.browser.shots import load_shot_plan

PLAN = load_shot_plan()
GROUP_IDS = frozenset(
    {
        "hl-hover-menu",
        "hl-which-one",
        "block-menu",
        "image-pin-menu",
        "inline-quiz-pin",
        "list-picker",
        "page-marks",
    }
)
SAMPLE_PATH = "/hover.html"
IMAGE_PAGE_PATH = "/sample.html"
# Paragraphs with a link and bold text: the page the marks are shot on (see test_page_marks.py).
PAGE_MARKS_PATH = "/page_marks.html"
PAGE_MARKS_MARK_SELECTOR = "p span.hl"
WAIT_SECONDS = 10
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
SCAN_BUTTON_SELECTOR = "button.scan"
HL_SELECTOR = "span.hl"
BLOCK_SELECTOR = "[data-kata-block]"
IMAGE_SELECTOR = "#pic"
IMAGE_PIN_SELECTOR = ".kata-image-pin"
IMAGE_MENU_SELECTOR = ".kata-image-pin-menu"
HOVER_MENU_SELECTOR = ".hl-hover-menu"
NOT_THIS_MEANING_SELECTOR = ".hl-hover-menu .not-this-meaning"
WHICH_ONE_SELECTOR = ".hl-which-one"
BLOCK_MENU_SELECTOR = ".kata-block-menu"
ADD_ALL_SELECTOR = ".kata-block-menu .block-add-list"
PICKER_SELECTOR = ".list-picker"
QUIZ_PIN_SELECTOR = ".kata-quiz-pin"
EXISTS_SCRIPT = "return !!document.querySelector(arguments[0])"
# The core answers the chunk index as the block id; hover.html's one paragraph is chunk 0.
BLOCK_IDS = [0]
CONCEPT_ID = 7
PAGE_MARKS_CONCEPT_ID = CONCEPT_ID + 10
SCANNED = CONCEPT_BY_ID["syn"]
CANDIDATES = [CONCEPT_BY_ID["ack"], CONCEPT_BY_ID["hs"]]
LIST_ID = 1
UNREACHABLE: dict[str, str] = {}


def _concept() -> dict[str, Any]:
    return {
        "word": "kata",
        "conceptId": CONCEPT_ID,
        "label": SCANNED.label,
        "definition": f"{SCANNED.label} in {SCANNED.topic}",
        "state": SCANNED.state,
        "candidates": [
            {"conceptId": CONCEPT_ID + 1 + index, "label": candidate.label}
            for index, candidate in enumerate(CANDIDATES)
        ],
    }


def _second_concept() -> dict[str, Any]:
    # The section quiz pin needs two new concepts (QUIZ_PIN_MIN_NEW_CONCEPTS); "hs" is the second new one.
    second = CONCEPT_BY_ID["hs"]
    return {
        "word": "handshake",
        "conceptId": CONCEPT_ID + 1 + len(CANDIDATES),
        "label": second.label,
        "definition": f"{second.label} in {second.topic}",
        "state": second.state,
        "candidates": [],
    }


def _page_marks_concept(index: int, word: str) -> dict[str, Any]:
    # The page-marks page words (CONCEPT_NAMES): a bold word and a word in the linked sentence.
    return {
        "word": word,
        "conceptId": PAGE_MARKS_CONCEPT_ID + index,
        "label": word,
        "definition": f"{word} in {SCANNED.topic}",
        "state": SCANNED.state,
        "candidates": [],
    }


def _stub_routes() -> dict[str, Any]:
    page_marks = [_page_marks_concept(index, word) for index, word in enumerate(CONCEPT_NAMES)]
    blocks = [
        {
            "blockId": block_id,
            "concepts": [_concept(), _second_concept(), *page_marks],
        }
        for block_id in BLOCK_IDS
    ]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
    lists = [
        {"id": LIST_ID, "name": LIST_NAMES[0], "item_count": 2},
        {"id": LIST_ID + 1, "name": LIST_NAMES[1], "item_count": 0},
    ]
    # The concept calls use unprefixed paths and the core answers snake_case JSON (see test_block_menu.py).
    return {
        "/scan/classification": {
            "area_id": 2,
            "topic_id": 3,
            "area": "net",
            "topic": "tcp",
            "candidates": [],
        },
        "/jobs": {"id": 1},
        "/jobs/1": {**done, "output": {"blocks": blocks}},
        "/v1/lists": lists,
    }


def _open_card(driver: Any) -> bool:
    """Click the collapsed pin icon, then report whether the card's Scan button is there."""
    deep_click_collapsed_icon(driver, PIN_BUTTON_SELECTOR)
    return deep_exists(driver, SCAN_BUTTON_SELECTOR)


def _move_to(driver: Any, selector: str) -> None:
    """Move the pointer onto the first element matching selector, in the light DOM or a shadow root."""
    from selenium.webdriver.common.action_chains import ActionChains

    element = deep_find(driver, selector)
    assert element is not None, f"no element matches {selector}"
    ActionChains(driver).move_to_element(element).perform()


def _scan_page(driver: Any, wait: Any, page_server: str, path: str) -> None:
    """Load the page at path, scan it from the card and wait for the highlighted word."""
    driver.get(f"{page_server}{path}")
    wait.until(lambda d: _open_card(d))
    wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
    wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, HL_SELECTOR))


def _scan_sample_page(driver: Any, wait: Any, page_server: str) -> None:
    _scan_page(driver, wait, page_server, SAMPLE_PATH)


def _page_marks(driver: Any, wait: Any, page_server: str) -> None:
    _scan_page(driver, wait, page_server, PAGE_MARKS_PATH)
    wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, PAGE_MARKS_MARK_SELECTOR))


def _hl_hover_menu(driver: Any, wait: Any, page_server: str) -> None:
    _scan_sample_page(driver, wait, page_server)
    _move_to(driver, HL_SELECTOR)
    wait.until(lambda d: deep_exists(d, HOVER_MENU_SELECTOR))
    assert_selector_inside_window(driver, HOVER_MENU_SELECTOR)


def _hl_which_one(driver: Any, wait: Any, page_server: str) -> None:
    _scan_sample_page(driver, wait, page_server)
    _move_to(driver, HL_SELECTOR)
    wait.until(lambda d: deep_click(d, NOT_THIS_MEANING_SELECTOR))
    wait.until(lambda d: deep_exists(d, WHICH_ONE_SELECTOR))


def _block_menu(driver: Any, wait: Any, page_server: str) -> None:
    _scan_sample_page(driver, wait, page_server)
    _move_to(driver, BLOCK_SELECTOR)
    wait.until(lambda d: deep_exists(d, BLOCK_MENU_SELECTOR))
    assert_selector_inside_window(driver, BLOCK_MENU_SELECTOR)


def _list_picker(driver: Any, wait: Any, page_server: str) -> None:
    _scan_sample_page(driver, wait, page_server)
    _move_to(driver, BLOCK_SELECTOR)
    wait.until(lambda d: deep_exists(d, ADD_ALL_SELECTOR))
    wait.until(lambda d: deep_click(d, ADD_ALL_SELECTOR))
    wait.until(lambda d: deep_exists(d, PICKER_SELECTOR))


def _inline_quiz_pin(driver: Any, wait: Any, page_server: str) -> None:
    _scan_sample_page(driver, wait, page_server)
    wait.until(lambda d: deep_exists(d, QUIZ_PIN_SELECTOR))


def _image_pin_menu(driver: Any, wait: Any, page_server: str) -> None:
    driver.get(f"{page_server}{IMAGE_PAGE_PATH}")
    wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, IMAGE_SELECTOR))
    _move_to(driver, IMAGE_SELECTOR)
    wait.until(lambda d: deep_find(d, IMAGE_PIN_SELECTOR) or deep_find(d, IMAGE_MENU_SELECTOR))
    # Hovering the pin opens the menu; the pin may already be open, so the pin move is optional.
    if deep_find(driver, IMAGE_PIN_SELECTOR) is not None:
        _move_to(driver, IMAGE_PIN_SELECTOR)
    wait.until(lambda d: deep_exists(d, IMAGE_MENU_SELECTOR))
    assert_selector_inside_window(driver, IMAGE_MENU_SELECTOR)


SCREEN_SETUPS: dict[str, Callable[[Any, Any, str], None]] = {
    "hl-hover-menu": _hl_hover_menu,
    "hl-which-one": _hl_which_one,
    "block-menu": _block_menu,
    "image-pin-menu": _image_pin_menu,
    "inline-quiz-pin": _inline_quiz_pin,
    "list-picker": _list_picker,
    "page-marks": _page_marks,
}


def test_group_ids_are_covered() -> None:
    assert_group_ids_covered(SCREEN_SETUPS, UNREACHABLE, GROUP_IDS)


@pytest.mark.parametrize("color_scheme", PLAN.schemes)
@pytest.mark.parametrize("screen", sorted(SCREEN_SETUPS))
def test_proto_overlay_shot(
    driver: Any,
    page_server: str,
    browser_name: str,
    color_scheme: str,
    screen: str,
) -> None:
    setup = SCREEN_SETUPS[screen]
    prepared: list[int] = []
    with signed_in_panel(driver, browser_name, color_scheme, _stub_routes()) as (
        _base_url,
        wait,
        _received,
    ):

        def prepare() -> None:
            setup(driver, wait, page_server)
            prepared.append(1)

        shoot_widths(driver, screen, color_scheme, browser_name, prepare)
    assert len(prepared) == len(load_shot_plan().sizes)
