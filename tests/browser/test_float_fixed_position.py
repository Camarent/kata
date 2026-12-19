"""Float card stays fixed in the viewport: the pin and the open card keep their place when the page scrolls.

The built content.js runs on float.html, as in test_float_menu_attached.py. The float (`.kata-float`, CSS in
ui/cardCss.ts) is position fixed, so a scroll of the host page leaves the pin and the open card where they
were in the viewport. The pin click opens the card, its cross collapses the float to the pill, and the pill
icon reopens the card. Runs on each browser (browser_name param, see conftest.py) at a desktop and a 390 px
viewport; nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_click, deep_exists, deep_find
from tests.browser.test_float_real_input import (
    DRAG_VIEWPORT,
    FLOAT_PATH,
    PIN_EXPANDED_SELECTOR,
    WAIT_SECONDS,
    _rect,
)

PIN_BOX_SELECTOR = ".kata-float .pinwrap"
MASCOT_SELECTOR = ".kata-float .pinwrap .pinbtn"
COLLAPSE_SELECTOR = ".kata-float .pinwrap .x"
PIN_COLLAPSED_SELECTOR = ".kata-float[data-screen='pin-collapsed']"
PILL_ICON_SELECTOR = f"{PIN_COLLAPSED_SELECTOR} .pinhandle .pinbtn"
CARD_SELECTOR = ".card-main"
MOBILE_VIEWPORT = (390, 844)
# Vertical scroll of the host page in the scroll check: the spacer below is taller than the viewport plus this.
SCROLL_PX = 800
# Height of the spacer that makes the host page scrollable; the float does not own it.
SPACER_HEIGHT_PX = 3000
# Pixels of slack for a rect compared before and after the scroll: fractional layout rounding only.
STILL_TOLERANCE_PX = 1
VIEWPORTS = (DRAG_VIEWPORT, MOBILE_VIEWPORT)


def _open_float(driver: Any, page_server: str, viewport: tuple[int, int]) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(*viewport)
    driver.get(f"{page_server}{FLOAT_PATH}")
    WebDriverWait(driver, WAIT_SECONDS).until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))


def _add_spacer(driver: Any) -> None:
    driver.execute_script(
        "const spacer = document.createElement('div');"
        "spacer.id = 'kata-test-spacer';"
        "spacer.style.height = arguments[0] + 'px';"
        "document.body.appendChild(spacer);",
        SPACER_HEIGHT_PX,
    )


def _click_mascot(driver: Any) -> None:
    mascot = deep_find(driver, MASCOT_SELECTOR)
    assert mascot is not None, f"pin mascot not found: {MASCOT_SELECTOR}"
    mascot.click()


def _wait_card(driver: Any) -> None:
    from selenium.webdriver.support.ui import WebDriverWait

    WebDriverWait(driver, WAIT_SECONDS).until(lambda d: deep_exists(d, CARD_SELECTOR))


def _assert_same_top(label: str, before: dict[str, float], after: dict[str, float]) -> None:
    assert abs(after["top"] - before["top"]) <= STILL_TOLERANCE_PX, (
        f"{label} moved with the page scroll: top {before['top']} -> {after['top']}"
    )


def test_float_and_card_stay_fixed_when_page_scrolls(
    browser_name: str, driver: Any, page_server: str
) -> None:
    for viewport in VIEWPORTS:
        _open_float(driver, page_server, viewport)
        _add_spacer(driver)
        _click_mascot(driver)
        _wait_card(driver)
        pin_before = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
        card_before = _rect(driver, deep_find(driver, CARD_SELECTOR))

        driver.execute_script("window.scrollTo(0, arguments[0]);", SCROLL_PX)
        scroll_y = driver.execute_script("return window.scrollY")
        assert scroll_y >= SCROLL_PX - STILL_TOLERANCE_PX, (
            f"{viewport}: host page did not scroll, scrollY {scroll_y}"
        )
        pin_after = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
        card_after = _rect(driver, deep_find(driver, CARD_SELECTOR))
        _assert_same_top(f"{viewport} pin", pin_before, pin_after)
        _assert_same_top(f"{viewport} card", card_before, card_after)


def test_pin_click_opens_card_and_collapse_reopens(
    browser_name: str, driver: Any, page_server: str
) -> None:
    from selenium.webdriver.support.ui import WebDriverWait

    for viewport in VIEWPORTS:
        _open_float(driver, page_server, viewport)
        _click_mascot(driver)
        _wait_card(driver)

        assert deep_click(driver, COLLAPSE_SELECTOR), (
            f"collapse control not found: {COLLAPSE_SELECTOR}"
        )
        WebDriverWait(driver, WAIT_SECONDS).until(lambda d: deep_exists(d, PIN_COLLAPSED_SELECTOR))

        pill_icon = deep_find(driver, PILL_ICON_SELECTOR)
        assert pill_icon is not None, f"pill icon not found: {PILL_ICON_SELECTOR}"
        # Script click: the open card host can cover the pill, which a real click would hit (Firefox, ElementClickIntercepted).
        driver.execute_script("arguments[0].click();", pill_icon)
        _wait_card(driver)
