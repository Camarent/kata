"""Float menu is attached to the pin: it opens beside the pin inside the viewport and follows the pin.

The built content.js runs on float.html, as in test_float_drag_select.py. The menu is `.kata-float
.kata-popover` (ui/card/pin.tsx PinActions, ui/card/pinView.tsx PinView) and the pin box is `.pinwrap`.
Adjacent means the menu and the pin box touch with at most ADJACENT_GAP_PX of space between them, in
either direction (the menu opens above the pin, or below it when there is no room above).
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_exists, deep_find
from tests.browser.test_float_real_input import (
    DRAG_HANDLE_SELECTOR,
    DRAG_VIEWPORT,
    FLOAT_PATH,
    PIN_EXPANDED_SELECTOR,
    WAIT_SECONDS,
    _drag_by_mouse,
    _rect,
    _rect_inside_viewport,
)

PIN_BOX_SELECTOR = ".kata-float .pinwrap"
MENU_OPEN_SELECTOR = ".kata-float button[aria-haspopup='menu']"
MENU_SELECTOR = ".kata-float .kata-popover"
# Largest space allowed between the menu box and the pin box for them to count as touching.
ADJACENT_GAP_PX = 16
# Pin top after the drag to the top edge: the menu has no room above, so it must open below the pin.
TOP_EDGE_PIN_TOP_PX = 12


def _gap(menu: dict[str, float], pin: dict[str, float]) -> float:
    """Vertical space between the two boxes; negative when they overlap or do not line up sideways."""
    horizontal_overlap = min(menu["right"], pin["right"]) - max(menu["left"], pin["left"])
    if horizontal_overlap <= 0:
        return -1.0
    if menu["bottom"] <= pin["top"]:
        return pin["top"] - menu["bottom"]
    if menu["top"] >= pin["bottom"]:
        return menu["top"] - pin["bottom"]
    return -1.0


def _open_float(driver: Any, page_server: str) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    width, height = DRAG_VIEWPORT
    driver.set_window_size(width, height)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    wait.until(lambda d: _rect_inside_viewport(d, _rect(d, deep_find(d, PIN_BOX_SELECTOR))))


def _open_menu(driver: Any) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.execute_script("arguments[0].click();", deep_find(driver, MENU_OPEN_SELECTOR))
    WebDriverWait(driver, WAIT_SECONDS).until(lambda d: deep_exists(d, MENU_SELECTOR))


def _assert_attached(driver: Any, label: str) -> None:
    pin = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
    menu = _rect(driver, deep_find(driver, MENU_SELECTOR))
    assert _rect_inside_viewport(driver, menu), (
        f"{label}: menu outside the viewport: {menu} (pin {pin})"
    )
    gap = _gap(menu, pin)
    assert 0 <= gap <= ADJACENT_GAP_PX, (
        f"{label}: menu not beside the pin, gap {gap}: menu {menu} pin {pin}"
    )


def _drag_grip(driver: Any, browser_name: str, dx: float, dy: float) -> None:
    grip = deep_find(driver, DRAG_HANDLE_SELECTOR)
    _drag_by_mouse(driver, browser_name, grip, dx, dy)


def test_menu_opens_beside_pin_inside_viewport(
    driver: Any, page_server: str, browser_name: str
) -> None:
    _open_float(driver, page_server)
    # Drag the pin to the top edge: an upward-opening menu would fall off the page there.
    pin = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
    _drag_grip(driver, browser_name, 0, TOP_EDGE_PIN_TOP_PX - pin["top"])
    moved = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
    assert abs(moved["top"] - TOP_EDGE_PIN_TOP_PX) <= 2, f"pin did not reach the top edge: {moved}"

    _open_menu(driver)
    _assert_attached(driver, "menu opened at the top edge")


def test_menu_follows_pin_after_drag(driver: Any, page_server: str, browser_name: str) -> None:
    _open_float(driver, page_server)
    _open_menu(driver)
    _assert_attached(driver, "menu opened at the start spot")

    _drag_grip(driver, browser_name, -200, -150)
    _assert_attached(driver, "menu after the grip drag")
