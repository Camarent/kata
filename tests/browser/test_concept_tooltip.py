"""Browser proof: a hovered concept shows its explanation and its references through the shared concept tooltip.

The scan and hover flow is the one test_hover_menu.py runs against the stub core. Here the hover menu
must carry the concept tooltip's explanation text (concept-tooltip-text) and its references line. The scan
stores the page url as the item's source, so the references line is that url, whole. Runs on each browser
(browser_name param, see conftest.py).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.hover_flow import CONCEPT_LABEL, SAMPLE_PATH, scan_and_hover, stub_routes
from browser.panel_page import open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

EXPLANATION_SELECTOR = ".concept-tooltip-text"
REFERENCE_SELECTOR = ".concept-tooltip-refs li"
EXPLANATION = "a practised form"
PHONE_VIEWPORT = (390, 844)
DESKTOP_VIEWPORT = (1280, 800)


@pytest.mark.parametrize("viewport", [PHONE_VIEWPORT, DESKTOP_VIEWPORT], ids=["390px", "desktop"])
def test_hover_menu_shows_concept_tooltip_explanation(
    browser_name: str, driver: Any, page_server: str, viewport: tuple[int, int]
) -> None:
    # The extension APIs (chrome.storage) exist only on an extension page: open the panel first, as
    # test_hover_menu.py does, then seed the session from it.
    driver.set_window_size(*viewport)
    open_panel(driver, browser_name)
    with stub_core(stub_routes()) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        menu = scan_and_hover(driver)
        assert CONCEPT_LABEL in menu.text
        explanation = driver.execute_script(
            "const el = arguments[0].querySelector(arguments[1]); return el ? el.textContent : null;",
            menu,
            EXPLANATION_SELECTOR,
        )
        assert explanation == EXPLANATION


@pytest.mark.parametrize("viewport", [PHONE_VIEWPORT, DESKTOP_VIEWPORT], ids=["390px", "desktop"])
def test_hover_menu_shows_concept_references(
    browser_name: str, driver: Any, page_server: str, viewport: tuple[int, int]
) -> None:
    driver.set_window_size(*viewport)
    open_panel(driver, browser_name)
    with stub_core(stub_routes()) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        page_url = f"{page_server}{SAMPLE_PATH}"
        driver.get(page_url)
        menu = scan_and_hover(driver)
        labels = driver.execute_script(
            "return Array.from(arguments[0].querySelectorAll(arguments[1]), (li) => li.textContent);",
            menu,
            REFERENCE_SELECTOR,
        )
        assert labels == [page_url]
