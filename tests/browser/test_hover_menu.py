"""Browser proof: a scan on the page highlights its words and a hovered word opens the concept menu.

The built extension (content.js and the background) runs against the stub core: the classification
and the extraction job answer one concept, "kata", for every block. The card's Scan button starts the
scan; the highlighted word then shows the hover menu with the concept name and the New / Learning /
Known buttons. Runs once per browser (browser_name param, see conftest.py); a missing browser,
driver or selenium skips that case, and nothing here reaches beyond 127.0.0.1.

A second case seeds a concept with an earlier merge (alsoKnownAs): the menu shows the "Also known as"
line, and its Undo button sends the merge undo and takes the label off the menu.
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

# A page whose only scanned block is the paragraph holding the word. sample.html puts its paragraph
# under a heading, and the scanner gives the heading the block id, so the word would not be wrapped.
SAMPLE_PATH = "/hover.html"
WAIT_SECONDS = 10
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
SCAN_BUTTON_SELECTOR = "button.scan"
HL_SELECTOR = "span.hl"
MENU_SELECTOR = ".hl-hover-menu"
UNDO_BUTTON_SELECTOR = '[data-role="also-known-undo"]'
CONCEPT_LABEL = "Kata"
STATE_LABELS = ("New", "Learning", "Known")
ALSO_KNOWN_LABEL = "SYN-ACK"
ALSO_KNOWN_HEADING = "Also known as"
MERGE_ID = 5
UNDO_PATH = f"/concepts/merges/{MERGE_ID}/undo"
# The core answers the chunk index as the block id; hover.html's one paragraph is chunk 0.
BLOCK_IDS = [0]
# Only the collapsed pin icon opens the main card (content.ts); the expanded mascot (in .pinwrap) opens
# the undo mini-menu. deep_click_collapsed_icon clicks the first match that is not in .pinwrap.


def open_card(driver: Any, pin_selector: str) -> bool:
    """Click the collapsed pin icon, then report whether the card's Scan button is there.

    The icon is in the DOM before its click listener is attached (content.ts, after mountPin), so an
    early click can miss. A repeated click is harmless: opening the card again redraws the same card.
    """
    deep_click_collapsed_icon(driver, pin_selector)
    return deep_exists(driver, SCAN_BUTTON_SELECTOR)


def _concept(also_known_as: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "word": "kata",
        "conceptId": 7,
        "label": CONCEPT_LABEL,
        "definition": "a practised form",
        "state": "new",
        "candidates": [],
        "alsoKnownAs": [] if also_known_as is None else also_known_as,
    }


def _stub_routes(also_known_as: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    blocks = [
        {"blockId": block_id, "concepts": [_concept(also_known_as)]} for block_id in BLOCK_IDS
    ]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
    # The concept calls use unprefixed paths (coreClientConcepts.ts, coreClient.ts enqueue/jobStatus)
    # and the core answers snake_case JSON (getClassification reads area_id and topic_id).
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
    }


def _menu_text(driver: Any) -> str:
    """The text of the hover menu, or "" while no menu is shown."""
    menu = deep_find(driver, MENU_SELECTOR)
    return "" if menu is None else menu.text


def _scan_and_hover(driver: Any) -> Any:
    """Open the card, scan the page, hover the highlighted word and return the hover menu element."""
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    wait = WebDriverWait(driver, WAIT_SECONDS)
    # The collapsed pin icon opens the main card (content.ts), then its Scan button starts the scan.
    wait.until(lambda d: open_card(d, PIN_BUTTON_SELECTOR))
    wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
    wait.until(
        lambda d: d.execute_script("return !!document.querySelector(arguments[0])", HL_SELECTOR)
    )

    word = deep_find(driver, HL_SELECTOR)
    assert word is not None
    ActionChains(driver).move_to_element(word).perform()
    # The menu lives in the overlay shadow root, so it is found with deep_find.
    wait.until(lambda d: deep_find(d, MENU_SELECTOR))
    menu = deep_find(driver, MENU_SELECTOR)
    assert menu is not None
    return menu


def test_hover_menu_opens_on_highlighted_word(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The extension APIs (chrome.storage) exist only on an extension page: open the panel first, as
    # test_signed_in_panel.py does, then seed the session from it.
    open_panel(driver, browser_name)
    with stub_core(_stub_routes()) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        menu = _scan_and_hover(driver)
        menu_text = menu.text
        assert CONCEPT_LABEL in menu_text
        # The state buttons are icons: their names live in aria-label (stateMenu.ts), not in the text.
        state_names = driver.execute_script(
            "return [...arguments[0].querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label'))",
            menu,
        )
        for label in STATE_LABELS:
            assert label in state_names


def test_hover_menu_undoes_also_known_as_label(
    browser_name: str, driver: Any, page_server: str
) -> None:
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    also_known_as = [{"mergeId": MERGE_ID, "label": ALSO_KNOWN_LABEL}]
    routes = _stub_routes(also_known_as)
    routes[UNDO_PATH] = {}
    received: list[str] = []
    with stub_core(routes, received=received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        menu = _scan_and_hover(driver)
        menu_text = menu.text
        assert ALSO_KNOWN_HEADING in menu_text
        assert ALSO_KNOWN_LABEL in menu_text

        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: deep_click(d, UNDO_BUTTON_SELECTOR))
        wait.until(lambda d: ALSO_KNOWN_LABEL not in _menu_text(d))
        assert f"POST {UNDO_PATH}" in received
