"""Browser proof: Undo on the collapsed pin reverts a word-menu state change and its word mark.

The built extension runs against the stub core: the classification and the extraction job answer one
"new" concept, "kata", for the only block. After the card's Scan button starts the scan, hovering a
word opens the word menu (ui/overlay/hlMenu.ts); its Known button sends `PUT /concepts/7/mark`, and
the word span turns "known" at once, even while the core call is only queued. The pin is then
collapsed (its cross), and the collapsed pin's Undo sends the previous state again: the stub gets a
second mark request and the word span returns to "new". The stub records only "METHOD /path", so the
request body is not checked here. Runs once per browser (browser_name param, see conftest.py); a
missing browser, driver or selenium skips that case, and nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import (
    deep_click,
    deep_click_collapsed_icon,
    deep_exists,
    deep_find,
    open_panel,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

SAMPLE_PATH = "/hover.html"
WAIT_SECONDS = 10
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
SCAN_BUTTON_SELECTOR = "button.scan"
HL_SELECTOR = "span.hl"
WORD_MENU_SELECTOR = ".hl-hover-menu"
KNOWN_SELECTOR = ".hl-hover-menu .state-known"
COLLAPSE_SELECTOR = ".kata-float .pinwrap button.x"
COLLAPSED_UNDO_SELECTOR = ".kata-float .pinhandle .pin-undo"
CONCEPT_ID = 7
MARK_REQUEST = f"PUT /concepts/{CONCEPT_ID}/mark"
# The core answers the chunk index as the block id; hover.html's one paragraph is chunk 0.
BLOCK_IDS = [0]
STATE_ATTR = "data-state"
STATE_NEW = "new"
STATE_KNOWN = "known"
MARK_STATE_SCRIPT = """
const span = document.querySelector(arguments[0]);
return span ? span.getAttribute('data-state') : null;
"""


def _concept() -> dict[str, Any]:
    return {
        "word": "kata",
        "conceptId": CONCEPT_ID,
        "label": "Kata",
        "definition": "a practised form",
        "state": STATE_NEW,
        "candidates": [],
    }


def _stub_routes() -> dict[str, Any]:
    blocks = [{"blockId": block_id, "concepts": [_concept()]} for block_id in BLOCK_IDS]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
    # The unprefixed paths and the snake_case JSON match the core routes (see test_block_menu.py).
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
        f"/concepts/{CONCEPT_ID}/mark": {},
    }


def open_card(driver: Any, pin_selector: str) -> bool:
    """Click the collapsed pin icon, then report whether the card's Scan button is there."""
    deep_click_collapsed_icon(driver, pin_selector)
    return deep_exists(driver, SCAN_BUTTON_SELECTOR)


def _mark_state(driver: Any) -> Any:
    return driver.execute_script(MARK_STATE_SCRIPT, HL_SELECTOR)


def test_collapsed_pin_undo_reverts_menu_state_and_word_mark(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    # The extension APIs (chrome.storage) exist only on an extension page: open the panel first, as
    # test_block_menu.py does, then seed the session from it.
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(_stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        # The collapsed pin icon opens the main card, then its Scan button starts the scan.
        wait.until(lambda d: open_card(d, PIN_BUTTON_SELECTOR))
        wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
        wait.until(lambda d: d.execute_script("return !!document.querySelector(arguments[0])", HL_SELECTOR))
        assert _mark_state(driver) == STATE_NEW

        # Hovering the word opens the word menu; its Known button is the menu's state change.
        word = deep_find(driver, HL_SELECTOR)
        assert word is not None
        ActionChains(driver).move_to_element(word).perform()
        wait.until(lambda d: deep_exists(d, WORD_MENU_SELECTOR))
        wait.until(lambda d: deep_click(d, KNOWN_SELECTOR))
        wait.until(lambda d: _mark_state(d) == STATE_KNOWN)
        wait.until(lambda _d: MARK_REQUEST in received)

        # Collapse the pin with its cross; the collapsed icon now carries Undo for the menu change.
        wait.until(lambda d: deep_click(d, COLLAPSE_SELECTOR))
        wait.until(lambda d: deep_exists(d, COLLAPSED_UNDO_SELECTOR))

        # Undo sends the previous state: a second mark request, and the word mark returns to "new".
        wait.until(lambda d: deep_click(d, COLLAPSED_UNDO_SELECTOR))
        wait.until(lambda _d: received.count(MARK_REQUEST) == 2)
        wait.until(lambda d: _mark_state(d) == STATE_NEW)
