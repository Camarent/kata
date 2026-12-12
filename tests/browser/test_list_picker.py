"""Browser proof: the block menu's "Add all to list" opens the list picker with the stub's lists, and a pick sends the add.

The built extension runs against the stub core: the classification and the extraction job answer one
concept, "kata", for the only block, and the stub holds two lists. Hovering the scanned block opens the
block menu (ui/overlay/blockMenu.ts); its "Add all to list" button swaps the menu body for the list picker
(ui/overlay/listPicker.ts), which must show both list names. Picking "Networking basics" sends
`POST /v1/lists/1/concepts` to the stub. Runs once per browser (browser_name param, see conftest.py); a
missing browser, driver or selenium skips that case, and nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
from typing import Any

from browser.panel_page import (
    deep_click,
    deep_click_collapsed_icon,
    deep_exists,
    deep_find,
    deep_find_all,
    open_panel,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

SAMPLE_PATH = "/hover.html"
WAIT_SECONDS = 10
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
SCAN_BUTTON_SELECTOR = "button.scan"
HL_SELECTOR = "span.hl"
BLOCK_SELECTOR = "[data-kata-block]"
ADD_ALL_SELECTOR = ".kata-block-menu .block-add-list"
# The picker has its own shadow root (listPicker.ts), apart from the block menu's: no ancestor in the selector.
PICKER_SELECTOR = ".list-picker"
PICKER_ROW_SELECTOR = ".list-picker .list-row"
PICKER_ADD_SELECTOR = ".list-picker .list-picker-add"
CONCEPT_ID = 7
LIST_ID = 1
LIST_NAMES = ["Networking basics", "Reading"]
# The stub's item counts, as the rows show them.
LIST_ROWS = [f"{LIST_NAMES[0]} (2)", f"{LIST_NAMES[1]} (0)"]
ADD_REQUEST = f"POST /v1/lists/{LIST_ID}/concepts"
# The collapsed pin icon opens the main card (content.ts); the expanded mascot is inside .pinwrap.
# deep_click_collapsed_icon clicks the first match that is not in .pinwrap.


def _picker_texts(driver: Any) -> list[str]:
    """Text of every list picker row ("name (count)"), in the overlay shadow root.

    The picker re-renders while the lists load, so a found row can go stale before its text is
    read; a stale hit yields no texts and the caller's wait re-finds fresh rows.
    """
    from selenium.common.exceptions import StaleElementReferenceException

    try:
        return [
            driver.execute_script("return arguments[0].textContent", el) or ""
            for el in deep_find_all(driver, PICKER_ROW_SELECTOR)
        ]
    except StaleElementReferenceException:
        return []


def _pick_list(driver: Any, row_text: str) -> bool:
    """Choose the radio row whose text is row_text, then press Add; False while either is not ready.

    The picker re-renders on every state change, so an element found here can go stale before the
    click; a stale hit returns False and the caller's wait re-finds fresh elements.
    """
    from selenium.common.exceptions import StaleElementReferenceException

    try:
        for row in deep_find_all(driver, PICKER_ROW_SELECTOR):
            if driver.execute_script("return arguments[0].textContent", row) != row_text:
                continue
            driver.execute_script("arguments[0].querySelector('input').click()", row)
            add = deep_find(driver, PICKER_ADD_SELECTOR)
            if add is None or not add.is_enabled():
                return False
            driver.execute_script("arguments[0].click()", add)
            return True
    except StaleElementReferenceException:
        return False
    return False


def open_card(driver: Any, pin_selector: str) -> bool:
    """Click the collapsed pin icon, then report whether the card's Scan button is there."""
    deep_click_collapsed_icon(driver, pin_selector)
    return deep_exists(driver, SCAN_BUTTON_SELECTOR)


def _concept() -> dict[str, Any]:
    return {
        "word": "kata",
        "conceptId": CONCEPT_ID,
        "label": "Kata",
        "definition": "a practised form",
        "state": "new",
        "candidates": [],
    }


def _stub_routes() -> dict[str, Any]:
    # The core answers the chunk index as the block id; hover.html's one paragraph is chunk 0.
    blocks = [{"blockId": 0, "concepts": [_concept()]}]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
    lists = [
        {"id": LIST_ID, "name": LIST_NAMES[0], "item_count": 2},
        {"id": 2, "name": LIST_NAMES[1], "item_count": 0},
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
        f"/v1/lists/{LIST_ID}/concepts": {"added": 1},
    }


def test_list_picker_opens_from_block_menu_and_pick_sends_add(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    # The extension APIs (chrome.storage) exist only on an extension page: open the panel first, as
    # test_block_menu.py does, then seed the session from it.
    open_panel(driver, browser_name)
    received: list[str] = []
    bodies: list[str] = []
    with stub_core(_stub_routes(), received, bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: open_card(d, PIN_BUTTON_SELECTOR))
        wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
        wait.until(
            lambda d: d.execute_script("return !!document.querySelector(arguments[0])", HL_SELECTOR)
        )

        block = deep_find(driver, BLOCK_SELECTOR)
        assert block is not None
        ActionChains(driver).move_to_element(block).perform()
        # The block menu and the picker live in the overlay shadow root, so they are found piercing it.
        wait.until(lambda d: deep_exists(d, ADD_ALL_SELECTOR))

        # The button opens the picker; both lists from the stub show as radio rows.
        wait.until(lambda d: deep_click(d, ADD_ALL_SELECTOR))
        wait.until(lambda d: deep_exists(d, PICKER_SELECTOR))
        wait.until(lambda d: all(row in _picker_texts(d) for row in LIST_ROWS))

        # Picking the first list and pressing Add sends the add to that list's id.
        wait.until(lambda d: _pick_list(d, LIST_ROWS[0]))
        wait.until(lambda _: ADD_REQUEST in received)
        assert ADD_REQUEST in received
        # The body carries the block's concept id.
        sent = json.loads(bodies[received.index(ADD_REQUEST)])
        assert sent["concept_ids"] == [CONCEPT_ID]
