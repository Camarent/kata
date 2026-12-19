"""Browser proof: a hovered concept shows its explanation through the shared concept tooltip at phone and desktop widths.

The scan and hover flow is the one test_hover_menu.py runs against the stub core. Here the hover menu
must carry the concept tooltip's explanation text (concept-tooltip-text). The hover item carries no sources
yet, so the references line is not asserted. Runs on each browser (browser_name param, see conftest.py).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.hover_flow import CONCEPT_LABEL, SAMPLE_PATH, scan_and_hover, stub_routes
from browser.panel_page import open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

EXPLANATION_SELECTOR = ".concept-tooltip-text"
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
        # No assertion on the references line: the hover item carries no sources yet (open decision, see the
        # task-15 fix report), so the test must not lock that absence in.
