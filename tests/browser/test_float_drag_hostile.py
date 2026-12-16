"""Floating menu drag under stepped real mouse input, on a plain and on a hostile page.

Stepped means ten small pointer moves between press and release, not one jump. The hostile page
(pages/float_hostile.html) swallows pointermove, pointerup and mouse events at window capture, and
pointerdown on its own content, before the float sees them. Helpers come from test_float_real_input:
they are not copied here. Chrome gets CDP `Input.dispatchMouseEvent`, Firefox gets ActionChains.

Outcome: reproduced. Tried: plain page and hostile page, Chrome and Firefox, ten stepped moves, a reload
after the drag, a second drag from the new spot. The plain page drags in both browsers; the hostile page
does not move in either, because its window capture listeners stop pointermove and pointerup before the
document listeners of the float. Fixed in pin.tsx onGripDown: the drag listeners sit on window, capture.
Untried hypotheses: a side panel open beside the page; a zoomed or high-dpi window.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_exists, deep_find
from browser.test_float_real_input import (
    DRAG_HANDLE_SELECTOR,
    DRAG_TOLERANCE_PX,
    DRAG_VIEWPORT,
    FLOAT_PATH,
    PIN_EXPANDED_SELECTOR,
    PIN_ROOT_SELECTOR,
    WAIT_SECONDS,
    _assert_inside_viewport,
    _assert_visible_content,
    _cdp_mouse,
    _rect,
    _rect_inside_viewport,
)

HOSTILE_PATH = "/float_hostile.html"
# Ten small moves: the drag is stepped, so a handler that only looks at the first move is caught.
DRAG_STEPS = 10
DRAG_DX = -40
DRAG_DY = -40
# The second drag starts from the first drop and moves the float the same way again.
SECOND_DX = -30
SECOND_DY = -30


def _stepped_drag(
    driver: Any, browser_name: str, grip: Any, dx: float, dy: float, steps: int = DRAG_STEPS
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.common.action_chains import ActionChains

    if browser_name == "chrome":
        rect = _rect(driver, grip)
        x = (rect["left"] + rect["right"]) / 2
        y = (rect["top"] + rect["bottom"]) / 2
        _cdp_mouse(driver, "mousePressed", x, y, "left", 1)
        for step in range(1, steps + 1):
            _cdp_mouse(
                driver, "mouseMoved", x + dx * step / steps, y + dy * step / steps, "left", 1
            )
        _cdp_mouse(driver, "mouseReleased", x + dx, y + dy, "left", 0)
        return
    chain = ActionChains(driver).move_to_element(grip).click_and_hold()
    for _ in range(steps):
        chain.move_by_offset(dx / steps, dy / steps)
    chain.release().perform()


def _open_float(driver: Any, page_server: str, path: str) -> Any:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    width, height = DRAG_VIEWPORT
    driver.set_window_size(width, height)
    driver.get(f"{page_server}{path}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    # The first spot is clamped after the stored position loads: wait for it before any read.
    wait.until(lambda d: _rect_inside_viewport(d, _rect(d, deep_find(d, PIN_ROOT_SELECTOR))))
    return wait


def _moved_by(before: dict[str, float], after: dict[str, float], dx: float, dy: float) -> bool:
    moved_x = after["left"] - before["left"]
    moved_y = after["top"] - before["top"]
    return abs(moved_x - dx) <= DRAG_TOLERANCE_PX and abs(moved_y - dy) <= DRAG_TOLERANCE_PX


def _same_spot(rect: dict[str, float], spot: dict[str, float]) -> bool:
    return (
        abs(rect["left"] - spot["left"]) <= DRAG_TOLERANCE_PX
        and abs(rect["top"] - spot["top"]) <= DRAG_TOLERANCE_PX
    )


def _assert_drag(
    driver: Any, browser_name: str, before: dict[str, float], dx: float, dy: float, label: str
) -> dict[str, float]:
    _stepped_drag(driver, browser_name, deep_find(driver, DRAG_HANDLE_SELECTOR), dx, dy)
    after = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    assert (after["left"], after["top"]) != (before["left"], before["top"]), (
        f"{label}: stepped mouse drag did not move the float: {before} -> {after}"
    )
    assert _moved_by(before, after, dx, dy), (
        f"{label}: stepped drag moved by ({after['left'] - before['left']}, "
        f"{after['top'] - before['top']}), expected ({dx}, {dy}): {before} -> {after}"
    )
    _assert_inside_viewport(driver, after)
    _assert_visible_content(driver)
    return after


def test_stepped_drag_plain_page_moves_and_persists(
    driver: Any, page_server: str, browser_name: str
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    _open_float(driver, page_server, FLOAT_PATH)
    before = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    after = _assert_drag(driver, browser_name, before, DRAG_DX, DRAG_DY, "plain page")

    # The position is saved on pointerup: after a reload the float opens on the dropped spot.
    driver.refresh()
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    wait.until(lambda d: _same_spot(_rect(d, deep_find(d, PIN_ROOT_SELECTOR)), after))
    reloaded = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    assert _same_spot(reloaded, after), f"reload lost the dropped spot: {after} -> {reloaded}"


def test_stepped_drag_hostile_page_moves(driver: Any, page_server: str, browser_name: str) -> None:
    _open_float(driver, page_server, HOSTILE_PATH)
    before = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    _assert_drag(driver, browser_name, before, DRAG_DX, DRAG_DY, "hostile page")


def test_second_drag_hostile_page_moves_again(
    driver: Any, page_server: str, browser_name: str
) -> None:
    _open_float(driver, page_server, HOSTILE_PATH)
    before = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    first = _assert_drag(driver, browser_name, before, DRAG_DX, DRAG_DY, "hostile first drag")
    _assert_drag(driver, browser_name, first, SECOND_DX, SECOND_DY, "hostile second drag")
