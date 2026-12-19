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

from browser.hover_flow import (
    CONCEPT_LABEL,
    SAMPLE_PATH,
    WAIT_SECONDS,
    menu_text,
    scan_and_hover,
    stub_routes,
)
from browser.panel_page import (
    deep_click,
    open_panel,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

UNDO_BUTTON_SELECTOR = '[data-role="also-known-undo"]'
STATE_LABELS = ("New", "Learning", "Known")
ALSO_KNOWN_LABEL = "SYN-ACK"
ALSO_KNOWN_HEADING = "Also known as"
MERGE_ID = 5
UNDO_PATH = f"/concepts/merges/{MERGE_ID}/undo"


def test_hover_menu_opens_on_highlighted_word(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The extension APIs (chrome.storage) exist only on an extension page: open the panel first, as
    # test_signed_in_panel.py does, then seed the session from it.
    open_panel(driver, browser_name)
    with stub_core(stub_routes()) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        menu = scan_and_hover(driver)
        menu_text_value = menu.text
        assert CONCEPT_LABEL in menu_text_value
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
    routes = stub_routes(also_known_as)
    routes[UNDO_PATH] = {}
    received: list[str] = []
    with stub_core(routes, received=received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        menu = scan_and_hover(driver)
        menu_text_value = menu.text
        assert ALSO_KNOWN_HEADING in menu_text_value
        assert ALSO_KNOWN_LABEL in menu_text_value

        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: deep_click(d, UNDO_BUTTON_SELECTOR))
        wait.until(lambda d: ALSO_KNOWN_LABEL not in menu_text(d))
        assert f"POST {UNDO_PATH}" in received
