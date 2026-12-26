"""Browser proof: an Ignore confirmed in the block menu removes the concept's mark on the page without a reload.

The built extension runs against the stub core: the classification and the extraction job answer one
concept, "kata", for the only block of hover.html. The card's Scan button starts the scan, and the block
then carries the word span `span.hl` of that concept. Hovering the block opens the block menu; Ignore, then
its confirm button, sends `PUT /concepts/7/ignore`, and the background tells the open tab to drop the
concept (backgroundMarkDrop.ts). The page keeps its state: a marker set on the window before the Ignore is
still there after it, and no span of the concept is left. Runs once per browser (browser_name param, see
conftest.py); a missing browser, driver or selenium skips that case, and nothing here reaches beyond 127.0.0.1.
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
BLOCK_SELECTOR = "[data-kata-block]"
CONCEPT_ROW_SELECTOR = ".kata-block-menu .concept-row"
IGNORE_SELECTOR = ".kata-block-menu .concept-ignore"
CONFIRM_SELECTOR = ".kata-block-menu .concept-actions .confirm-yes"
CONCEPT_LABEL = "Kata"
CONCEPT_ID = 7
IGNORE_REQUEST = f"PUT /concepts/{CONCEPT_ID}/ignore"
CONCEPT_SPAN_SELECTOR = f'span.hl[data-kata-concept="{CONCEPT_ID}"]'
NO_RELOAD_MARKER = "__kataNoReload"
# The core answers the chunk index as the block id; hover.html's one paragraph is chunk 0.
BLOCK_IDS = [0]


def open_card(driver: Any, pin_selector: str) -> bool:
    """Click the collapsed pin icon, then report whether the card's Scan button is there."""
    deep_click_collapsed_icon(driver, pin_selector)
    return deep_exists(driver, SCAN_BUTTON_SELECTOR)


def _concept() -> dict[str, Any]:
    return {
        "word": "kata",
        "conceptId": CONCEPT_ID,
        "label": CONCEPT_LABEL,
        "definition": "a practised form",
        "state": "new",
        "candidates": [],
    }


def _stub_routes() -> dict[str, Any]:
    blocks = [{"blockId": block_id, "concepts": [_concept()]} for block_id in BLOCK_IDS]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
    # The concept calls use unprefixed paths and the core answers snake_case JSON, as the block menu test does.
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
        f"/concepts/{CONCEPT_ID}/ignore": {},
    }


def _has_concept_span(driver: Any) -> bool:
    return bool(driver.execute_script("return !!document.querySelector(arguments[0])", CONCEPT_SPAN_SELECTOR))


def test_ignore_removes_the_mark_without_reload(browser_name: str, driver: Any, page_server: str) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(_stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: open_card(d, PIN_BUTTON_SELECTOR))
        wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
        wait.until(lambda d: _has_concept_span(d))
        # A reload would clear this marker; the mark must go without one.
        driver.execute_script(f"window.{NO_RELOAD_MARKER} = true;")

        block = deep_find(driver, BLOCK_SELECTOR)
        assert block is not None
        ActionChains(driver).move_to_element(block).perform()
        wait.until(lambda d: deep_exists(d, CONCEPT_ROW_SELECTOR))

        wait.until(lambda d: deep_click(d, IGNORE_SELECTOR))
        wait.until(lambda d: deep_click(d, CONFIRM_SELECTOR))
        wait.until(lambda _: IGNORE_REQUEST in received)
        wait.until(lambda d: not _has_concept_span(d))
        assert driver.execute_script(f"return window.{NO_RELOAD_MARKER} === true;") is True
