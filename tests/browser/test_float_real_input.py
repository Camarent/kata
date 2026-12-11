"""Floating menu under real mouse input: drag, viewport clamp, visible content.

The built content.js runs on float.html (no stub core, no harness bundle). The pin root is
`.kata-float` (extension/src/ui/card/pin.tsx); the drag grip is `.kata-float .drag`, the only element
whose pointerdown starts a drag. Unlike test_shots_float.py, the drag uses real input so a broken
hit target or a pointer problem makes it fail: Chrome gets CDP `Input.dispatchMouseEvent`, Firefox
gets ActionChains.
"""

from __future__ import annotations

import re
from typing import Any

from browser.panel_page import deep_exists, deep_find, deep_find_all

FLOAT_PATH = "/float.html"
PIN_ROOT_SELECTOR = ".kata-float"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
DRAG_HANDLE_SELECTOR = ".kata-float .drag"
# A grip press from the edge lands this many CSS px inside the grip's left edge.
EDGE_INSET_PX = 2
FLOAT_BUTTON_SELECTOR = ".kata-float button"
RECT_SCRIPT = "const r = arguments[0].getBoundingClientRect();return {left: r.left, top: r.top, right: r.right, bottom: r.bottom};"
# Walks up through shadow hosts to the first opaque background; reads text, label, icon and size.
BUTTON_SCRIPT = """
const el = arguments[0];
let bg = null;
for (let n = el; n; ) {
  const c = getComputedStyle(n).backgroundColor;
  if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; }
  n = n.parentElement || (n.getRootNode() && n.getRootNode().host) || null;
}
const r = el.getBoundingClientRect();
return {
  text: (el.textContent || '').trim(),
  label: el.getAttribute('aria-label') || '',
  hasIcon: !!el.querySelector('svg'),
  color: getComputedStyle(el).color,
  bg: bg,
  width: r.width,
  height: r.height,
};
"""
VIEWPORT_SCRIPT = "return [window.innerWidth, window.innerHeight];"
WAIT_SECONDS = 10
DRAG_VIEWPORT = (1280, 800)
RESIZE_VIEWPORT = (390, 844)
DRAG_DX = -40
DRAG_DY = -40
# Pixels of slack for the moved offset: the drag lands on the requested spot, with rounding.
DRAG_TOLERANCE_PX = 2
# WCAG 2.x AA minimum contrast ratio for normal text.
MIN_RATIO = 4.5


def _rect(driver: Any, element: Any) -> dict[str, float]:
    return driver.execute_script(RECT_SCRIPT, element)


def _rgb(css: str) -> tuple[float, float, float]:
    # Accepts rgb(...) and rgba(...); the alpha channel is ignored.
    first, second, third = re.findall(r"[\d.]+", css)[:3]
    return float(first), float(second), float(third)


def _luminance(rgb: tuple[float, float, float]) -> float:
    def channel(value: float) -> float:
        scaled = value / 255
        return scaled / 12.92 if scaled <= 0.03928 else ((scaled + 0.055) / 1.055) ** 2.4

    red, green, blue = (channel(c) for c in rgb)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def _contrast_ratio(first: tuple[float, float, float], second: tuple[float, float, float]) -> float:
    lighter, darker = sorted((_luminance(first), _luminance(second)), reverse=True)
    return (lighter + 0.05) / (darker + 0.05)


def _cdp_mouse(driver: Any, kind: str, x: float, y: float, button: str, buttons: int) -> None:
    driver.execute_cdp_cmd(
        "Input.dispatchMouseEvent",
        {
            "type": kind,
            "x": x,
            "y": y,
            "button": button,
            "buttons": buttons,
            "clickCount": 1 if kind != "mouseMoved" else 0,
        },
    )


def _drag_by_mouse(
    driver: Any, browser_name: str, grip: Any, dx: float, dy: float, from_edge: bool = False
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.common.action_chains import ActionChains

    # from_edge starts the press EDGE_INSET_PX inside the left edge of the grip, not at its centre.
    if browser_name == "chrome":
        rect = _rect(driver, grip)
        x = rect["left"] + EDGE_INSET_PX if from_edge else (rect["left"] + rect["right"]) / 2
        y = (rect["top"] + rect["bottom"]) / 2
        _cdp_mouse(driver, "mousePressed", x, y, "left", 1)
        _cdp_mouse(driver, "mouseMoved", x + dx, y + dy, "left", 1)
        _cdp_mouse(driver, "mouseReleased", x + dx, y + dy, "left", 0)
        return
    chain = ActionChains(driver)
    if from_edge:
        # W3C pointer offsets are measured from the element's centre: move to its left edge plus the inset.
        rect = _rect(driver, grip)
        chain.move_to_element_with_offset(
            grip, EDGE_INSET_PX - (rect["right"] - rect["left"]) / 2, 0
        )
    else:
        chain.move_to_element(grip)
    chain.click_and_hold().move_by_offset(dx, dy).release().perform()


def _rect_inside_viewport(driver: Any, rect: dict[str, float]) -> bool:
    inner_width, inner_height = driver.execute_script(VIEWPORT_SCRIPT)
    return (
        rect["left"] >= 0
        and rect["top"] >= 0
        and rect["right"] <= inner_width
        and rect["bottom"] <= inner_height
    )


def _assert_inside_viewport(driver: Any, rect: dict[str, float]) -> None:
    inner_width, inner_height = driver.execute_script(VIEWPORT_SCRIPT)
    assert rect["left"] >= 0 and rect["top"] >= 0, f"float starts outside viewport: {rect}"
    assert rect["right"] <= inner_width, f"float past right edge {inner_width}: {rect}"
    assert rect["bottom"] <= inner_height, f"float past bottom edge {inner_height}: {rect}"


def _assert_visible_content(driver: Any) -> None:
    # Zero-size buttons are not shown to the user (hidden states such as an undo toast): skip them.
    infos = [
        driver.execute_script(BUTTON_SCRIPT, b)
        for b in deep_find_all(driver, FLOAT_BUTTON_SELECTOR)
    ]
    visible = [info for info in infos if info["width"] > 0 and info["height"] > 0]
    assert visible, f"float shows no visible button; all buttons: {infos}"
    for info in visible:
        assert info["text"] or info["label"] or info["hasIcon"], f"button has no content: {info}"
        assert info["bg"] is not None, f"no opaque background behind button: {info}"
        ratio = _contrast_ratio(_rgb(info["color"]), _rgb(info["bg"]))
        assert ratio >= MIN_RATIO, f"{info['text'] or info['label']}: contrast {ratio:.2f}"


def test_float_real_mouse_drag_and_content(
    driver: Any, page_server: str, browser_name: str
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    width, height = DRAG_VIEWPORT
    driver.set_window_size(width, height)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))

    # The first spot is clamped after the stored position loads: wait for it before reading the start.
    wait.until(lambda d: _rect_inside_viewport(d, _rect(d, deep_find(d, PIN_ROOT_SELECTOR))))
    before = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    _assert_inside_viewport(driver, before)
    _drag_by_mouse(driver, browser_name, deep_find(driver, DRAG_HANDLE_SELECTOR), DRAG_DX, DRAG_DY)
    after = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    assert (after["left"], after["top"]) != (before["left"], before["top"]), (
        f"real mouse drag did not move the float: {before} -> {after}"
    )
    moved_x = after["left"] - before["left"]
    moved_y = after["top"] - before["top"]
    assert (
        abs(moved_x - DRAG_DX) <= DRAG_TOLERANCE_PX and abs(moved_y - DRAG_DY) <= DRAG_TOLERANCE_PX
    ), (
        f"real mouse drag moved by ({moved_x}, {moved_y}), expected ({DRAG_DX}, {DRAG_DY}): {before} -> {after}"
    )
    _assert_inside_viewport(driver, after)
    _assert_visible_content(driver)

    resize_width, resize_height = RESIZE_VIEWPORT
    # Firefox counts window chrome inside the outer width, so the outer width minus the inner width is
    # the chrome. Add it to the target so the inner viewport lands on resize_width, not below or above it.
    outer_width = driver.get_window_size()["width"]
    chrome_width = outer_width - driver.execute_script(VIEWPORT_SCRIPT)[0]
    driver.set_window_size(resize_width + chrome_width, resize_height)
    wait.until(lambda d: d.execute_script(VIEWPORT_SCRIPT)[0] == resize_width)
    # The float re-clamps on resize asynchronously: wait for the clamp before the final assert.
    wait.until(lambda d: _rect_inside_viewport(d, _rect(d, deep_find(d, PIN_ROOT_SELECTOR))))
    _assert_inside_viewport(driver, _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR)))
