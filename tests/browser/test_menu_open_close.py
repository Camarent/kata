"""Browser proof: one page menu at a time, and the block menu stays open on the way into it.

The built extension runs against the stub core (as in test_block_menu.py): the one block of the page
carries the concept "kata". Three cases: the pointer moved in small steps from the block into its menu
keeps the menu open; a button press in the block menu does not navigate the page; a heading with a
marked word shows its word menu and no block menu. Runs once per browser (browser_name param); a missing
browser, driver or selenium skips that case, and nothing here reaches beyond 127.0.0.1.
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
HEADING_PATH = "/hover_heading.html"
WAIT_SECONDS = 10
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
SCAN_BUTTON_SELECTOR = "button.scan"
HL_SELECTOR = "span.hl"
BLOCK_SELECTOR = "[data-kata-block]"
MENU_SELECTOR = ".kata-block-menu"
IGNORE_SELECTOR = ".kata-block-menu .concept-ignore"
POPOVER_SELECTOR = ".kata-popover"
CONCEPT_ID = 7
# Pointer steps in CSS pixels: small enough that every move crosses the block edge in several events.
STEP_PX = 2
EDGE_PX = 2
# The core answers the chunk index as the block id; each test page's first block is chunk 0.
BLOCK_IDS = [0]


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
    blocks = [{"blockId": block_id, "concepts": [_concept()]} for block_id in BLOCK_IDS]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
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


def _scan_page(driver: Any, page_server: str, path: str) -> Any:
    """Load `path`, scan it, and return the wait for the marks. The panel is opened by the caller first."""
    from selenium.webdriver.support.ui import WebDriverWait

    driver.get(f"{page_server}{path}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: open_card(d, PIN_BUTTON_SELECTOR))
    wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
    wait.until(lambda d: d.execute_script("return !!document.querySelector(arguments[0])", HL_SELECTOR))
    return wait


def test_block_menu_stays_open_when_pointer_moves_into_it(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture skips first when selenium is missing, so this import is reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains

    # The extension APIs (chrome.storage) exist only on an extension page: open the panel first.
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(_stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = _scan_page(driver, page_server, SAMPLE_PATH)
        block = deep_find(driver, BLOCK_SELECTOR)
        assert block is not None
        ActionChains(driver).move_to_element(block).perform()
        wait.until(lambda d: deep_exists(d, MENU_SELECTOR))
        menu = deep_find(driver, MENU_SELECTOR)
        assert menu is not None
        # From the block's bottom edge down to the menu's top edge, in small steps.
        # The left edge, away from the marked word: a pointer on the word belongs to its word menu.
        # W3C pointer offsets are from the element's center, not its top-left corner, and the menu
        # is narrower than the block: aim at the left edge so the steps land inside the menu.
        height = int(block.size["height"])
        width = int(block.size["width"])
        dy = int(menu.location["y"] - block.location["y"])
        steps = max(0, (dy - height + 2) // STEP_PX)
        chain = ActionChains(driver).move_to_element_with_offset(
            block, EDGE_PX - width // 2, height - 1 - height // 2
        )
        for _ in range(steps):
            chain = chain.move_by_offset(0, STEP_PX)
        chain.perform()
        assert deep_exists(driver, MENU_SELECTOR)


def test_button_press_in_block_menu_does_not_navigate(browser_name: str, driver: Any, page_server: str) -> None:
    from selenium.webdriver.common.action_chains import ActionChains

    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(_stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = _scan_page(driver, page_server, SAMPLE_PATH)
        url_before = driver.current_url
        block = deep_find(driver, BLOCK_SELECTOR)
        assert block is not None
        ActionChains(driver).move_to_element(block).perform()
        wait.until(lambda d: deep_exists(d, IGNORE_SELECTOR))
        wait.until(lambda d: deep_click(d, IGNORE_SELECTOR))
        assert driver.current_url == url_before


def test_heading_shows_its_word_menu_and_no_block_menu(browser_name: str, driver: Any, page_server: str) -> None:
    from selenium.webdriver.common.action_chains import ActionChains

    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(_stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = _scan_page(driver, page_server, HEADING_PATH)
        word = deep_find(driver, HL_SELECTOR)
        assert word is not None
        ActionChains(driver).move_to_element(word).perform()
        wait.until(lambda d: deep_exists(d, POPOVER_SELECTOR))
        popover = deep_find(driver, POPOVER_SELECTOR)
        assert popover is not None and popover.is_displayed()
        assert not deep_exists(driver, MENU_SELECTOR)
