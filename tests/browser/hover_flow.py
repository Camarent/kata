"""Shared scan-and-hover flow for the browser tests that open the concept hover menu on hover.html.

The built extension runs against the stub core: the classification and the extraction job answer one
concept, "Kata", for every block. stub_routes builds those answers; scan_and_hover opens the card, scans
the page and returns the hover menu element. Helpers take the driver and return plain values, so each
test module imports what it needs.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import (
    deep_click,
    deep_click_collapsed_icon,
    deep_exists,
    deep_find,
)

# A page whose only scanned block is the paragraph holding the word. sample.html puts its paragraph
# under a heading, and the scanner gives the heading the block id, so the word would not be wrapped.
SAMPLE_PATH = "/hover.html"
WAIT_SECONDS = 10
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
SCAN_BUTTON_SELECTOR = "button.scan"
HL_SELECTOR = "span.hl"
MENU_SELECTOR = ".hl-hover-menu"
CONCEPT_LABEL = "Kata"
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


def concept_payload(also_known_as: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "word": "kata",
        "conceptId": 7,
        "label": CONCEPT_LABEL,
        "definition": "a practised form",
        "state": "new",
        "candidates": [],
        "alsoKnownAs": [] if also_known_as is None else also_known_as,
    }


def stub_routes(also_known_as: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    blocks = [
        {"blockId": block_id, "concepts": [concept_payload(also_known_as)]}
        for block_id in BLOCK_IDS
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


def menu_text(driver: Any) -> str:
    """The text of the hover menu, or "" while no menu is shown."""
    menu = deep_find(driver, MENU_SELECTOR)
    return "" if menu is None else menu.text


def scan_and_hover(driver: Any) -> Any:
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
