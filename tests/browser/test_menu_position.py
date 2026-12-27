"""Browser proof: at a 390px window, the word and block menus open inside the window, and the pointer can reach a word menu.

The built extension runs against the stub core (hover_flow.stub_routes). The page is narrowed to a phone
width, the word highlight nearest the right edge is hovered, and its menu must lie inside the window
(left at 0 or more, right at or below the window width). The block menu gets the same check. Then the
pointer moves from that word into its menu in 2px steps: the menu must stay open for every step, which
needs the transparent bridge over the gap between word and menu (cardCss). A missing browser, driver or
selenium skips that case, and nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.hover_flow import (
    HL_SELECTOR,
    MENU_SELECTOR,
    PIN_BUTTON_SELECTOR,
    SAMPLE_PATH,
    SCAN_BUTTON_SELECTOR,
    WAIT_SECONDS,
    open_card,
    stub_routes,
)
from browser.panel_page import deep_click, deep_exists, deep_find, open_panel
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

PHONE_WIDTH_PX = 390
PHONE_HEIGHT_PX = 800
BLOCK_SELECTOR = "[data-kata-block]"
BLOCK_MENU_SELECTOR = ".kata-block-menu"
# Pointer step for the walk from word to menu: small enough to land in the 6px gap at least once.
STEP_PX = 2

# The rightmost highlight: the one whose right edge is furthest from the left, i.e. nearest the window edge.
RIGHTMOST_HL_SCRIPT = (
    "return [...document.querySelectorAll(arguments[0])]"
    ".reduce((a, b) => (b.getBoundingClientRect().right > a.getBoundingClientRect().right ? b : a));"
)
# Left, right and the window width, read in the page so scrollbars and zoom do not skew the check.
RECT_IN_WINDOW_SCRIPT = (
    "const r = arguments[0].getBoundingClientRect(); return [r.left, r.right, window.innerWidth];"
)


def _assert_inside_window(driver: Any, element: Any) -> None:
    left, right, window_width = driver.execute_script(RECT_IN_WINDOW_SCRIPT, element)
    assert left >= 0, f"menu left edge {left} is left of the window"
    assert right <= window_width, f"menu right edge {right} is past the window width {window_width}"


@pytest.mark.browser
def test_word_and_block_menus_open_inside_phone_window_and_pointer_reaches_word_menu(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        # set_window_size sets the outer window; headless leaves the viewport short of it (192px), so
        # set_viewport corrects the outer size until innerWidth/innerHeight match the phone size.
        set_viewport(driver, PHONE_WIDTH_PX, PHONE_HEIGHT_PX)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: open_card(d, PIN_BUTTON_SELECTOR))
        wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
        wait.until(
            lambda d: d.execute_script("return !!document.querySelector(arguments[0])", HL_SELECTOR)
        )

        # Block first: with the word menu open its popover can cover the block's centre, so the
        # block would never get the pointer. Hovering the word afterwards closes the block menu
        # through the shared menu slot.
        block = deep_find(driver, BLOCK_SELECTOR)
        assert block is not None
        ActionChains(driver).move_to_element(block).perform()
        wait.until(lambda d: deep_exists(d, BLOCK_MENU_SELECTOR))
        block_menu = deep_find(driver, BLOCK_MENU_SELECTOR)
        assert block_menu is not None
        _assert_inside_window(driver, block_menu)

        word = driver.execute_script(RIGHTMOST_HL_SCRIPT, HL_SELECTOR)
        ActionChains(driver).move_to_element(word).perform()
        wait.until(
            lambda d: (menu := deep_find(d, MENU_SELECTOR)) is not None and menu.is_displayed()
        )
        word_menu = deep_find(driver, MENU_SELECTOR)
        assert word_menu is not None
        _assert_inside_window(driver, word_menu)

        # Walk the pointer down from the word through the gap into its menu.
        menu_top = driver.execute_script(
            "return arguments[0].getBoundingClientRect().top;", word_menu
        )
        # The pointer rests on the word's centre after move_to_element; each step moves it down.
        pointer_y = driver.execute_script(
            "const r = arguments[0].getBoundingClientRect(); return (r.top + r.bottom) / 2;", word
        )
        while pointer_y < menu_top + STEP_PX:
            ActionChains(driver).move_by_offset(0, STEP_PX).perform()
            pointer_y += STEP_PX
            assert word_menu.is_displayed(), f"word menu closed at pointer y {pointer_y}"
