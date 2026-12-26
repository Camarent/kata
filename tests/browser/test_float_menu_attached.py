"""Float card is attached to the pin: the mascot opens it beside the pin inside the viewport, and it follows the pin.

The built content.js runs on float.html, as in test_float_drag_select.py. The mascot is the `.pinbtn` in
`.pinwrap` (ui/card/pinView.tsx PinView), the pin box is `.pinwrap` and the card is `.card-main`
(ui/card/cardMain.tsx), mounted in the card host beside the pin (ui/card/pinPosition.ts).
Adjacent means the card and the pin box touch with at most ADJACENT_GAP_PX of space between them, in
either direction (the card opens above the pin, or below it when there is no room above).
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_click, deep_exists, deep_find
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
MASCOT_SELECTOR = ".kata-float .pinwrap .pinbtn"
CARD_SELECTOR = ".card-main"
# Largest space allowed between the card box and the pin box for them to count as touching.
ADJACENT_GAP_PX = 16
# Pin top after the drag to the top edge: the card has no room above, so it must open below the pin.
TOP_EDGE_PIN_TOP_PX = 12
# Pixels of slack for a box moved by the grip drag: the drag lands on the requested spot, with rounding.
FOLLOW_TOLERANCE_PX = 2
# Grip drag used by the follow check: left and a little up. The card is about 514 px tall, so a longer
# climb leaves no room beside the pin inside the viewport and the card cannot stay attached.
FOLLOW_DX = -200
FOLLOW_DY = -40


def _gap(card: dict[str, float], pin: dict[str, float]) -> float:
    """Vertical space between the two boxes; negative when they overlap or do not line up sideways."""
    horizontal_overlap = min(card["right"], pin["right"]) - max(card["left"], pin["left"])
    if horizontal_overlap <= 0:
        return -1.0
    if card["bottom"] <= pin["top"]:
        return pin["top"] - card["bottom"]
    if card["top"] >= pin["bottom"]:
        return card["top"] - pin["bottom"]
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


def _open_card(driver: Any) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    assert deep_click(driver, MASCOT_SELECTOR), "no mascot to open the card"
    WebDriverWait(driver, WAIT_SECONDS).until(lambda d: deep_exists(d, CARD_SELECTOR))


def _assert_attached(driver: Any, label: str) -> None:
    pin = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
    card = _rect(driver, deep_find(driver, CARD_SELECTOR))
    assert _rect_inside_viewport(driver, card), (
        f"{label}: card outside the viewport: {card} (pin {pin})"
    )
    gap = _gap(card, pin)
    assert 0 <= gap <= ADJACENT_GAP_PX, (
        f"{label}: card not beside the pin, gap {gap}: card {card} pin {pin}"
    )


def _drag_grip(driver: Any, browser_name: str, dx: float, dy: float) -> None:
    grip = deep_find(driver, DRAG_HANDLE_SELECTOR)
    _drag_by_mouse(driver, browser_name, grip, dx, dy)


def test_card_opens_beside_pin_inside_viewport(
    driver: Any, page_server: str, browser_name: str
) -> None:
    _open_float(driver, page_server)
    # Drag the pin to the top edge: an upward-opening card would fall off the page there.
    pin = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
    _drag_grip(driver, browser_name, 0, TOP_EDGE_PIN_TOP_PX - pin["top"])
    moved = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
    assert abs(moved["top"] - TOP_EDGE_PIN_TOP_PX) <= 2, f"pin did not reach the top edge: {moved}"

    _open_card(driver)
    _assert_attached(driver, "card opened at the top edge")


def test_card_follows_pin_after_drag(driver: Any, page_server: str, browser_name: str) -> None:
    _open_float(driver, page_server)
    _open_card(driver)
    _assert_attached(driver, "card opened at the start spot")
    pin_before = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
    card_before = _rect(driver, deep_find(driver, CARD_SELECTOR))

    _drag_grip(driver, browser_name, FOLLOW_DX, FOLLOW_DY)
    pin_after = _rect(driver, deep_find(driver, PIN_BOX_SELECTOR))
    card_after = _rect(driver, deep_find(driver, CARD_SELECTOR))
    # The grip drag moves the pin and the open card by the same horizontal offset. Vertically the card may
    # flip to the other side of the pin (no room above after the move), so only its attachment is checked there.
    for label, before, after in (("pin", pin_before, pin_after), ("card", card_before, card_after)):
        moved_x = after["left"] - before["left"]
        assert abs(moved_x - FOLLOW_DX) <= FOLLOW_TOLERANCE_PX, (
            f"{label} did not follow the grip drag: moved x {moved_x}, expected {FOLLOW_DX}: {before} -> {after}"
        )
    _assert_attached(driver, "card after the grip drag")
