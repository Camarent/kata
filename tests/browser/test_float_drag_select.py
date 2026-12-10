"""Floating pin grip: a real-mouse drag across page text selects nothing and still moves the pin.

The built content.js runs on float.html, as in test_float_real_input.py. The drag grip is
`.kata-float .drag`. A drag that starts on the grip must not select the page text it crosses, and the
pin must still move to the released spot. The shots write only when KATA_BROWSER_SHOTS_DIR is set.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_exists, deep_find
from tests.browser.shots import save_shot
from tests.browser.test_float_real_input import (
    DRAG_HANDLE_SELECTOR,
    DRAG_VIEWPORT,
    FLOAT_PATH,
    PIN_EXPANDED_SELECTOR,
    PIN_ROOT_SELECTOR,
    WAIT_SECONDS,
    _drag_by_mouse,
    _rect,
    _rect_inside_viewport,
)


def _rect_at(driver: Any, spot: dict[str, Any]) -> dict[str, Any] | bool:
    """Return the pin rect once it sits at `spot`, else False so WebDriverWait keeps polling."""
    rect = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    if (rect["left"], rect["top"]) == (spot["left"], spot["top"]):
        return rect
    return False


PARAGRAPH_CENTER_SCRIPT = """
const r = document.querySelector('main p').getBoundingClientRect();
return {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2};
"""
SELECTED_TEXT_SCRIPT = "return window.getSelection().toString();"


def test_drag_grip_keeps_selection_empty(driver: Any, page_server: str, browser_name: str) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    width, height = DRAG_VIEWPORT
    driver.set_window_size(width, height)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    wait.until(lambda d: _rect_inside_viewport(d, _rect(d, deep_find(d, PIN_ROOT_SELECTOR))))

    before = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    save_shot(driver, f"float-drag-before-{browser_name}")
    grip = deep_find(driver, DRAG_HANDLE_SELECTOR)
    # The drag ends on the paragraph, so it crosses page text and stays inside the viewport.
    target = driver.execute_script(PARAGRAPH_CENTER_SCRIPT)
    grip_rect = _rect(driver, grip)
    grip_x = (grip_rect["left"] + grip_rect["right"]) / 2
    grip_y = (grip_rect["top"] + grip_rect["bottom"]) / 2
    _drag_by_mouse(driver, browser_name, grip, target["x"] - grip_x, target["y"] - grip_y)
    after = _rect(driver, deep_find(driver, PIN_ROOT_SELECTOR))
    save_shot(driver, f"float-drag-after-{browser_name}")

    selected = driver.execute_script(SELECTED_TEXT_SCRIPT)
    assert selected == "", f"grip drag selected page text: {selected!r}"
    assert (after["left"], after["top"]) != (before["left"], before["top"]), (
        f"grip drag did not move the pin: {before} -> {after}"
    )
    # chrome.storage is not reachable from the page's own script, so the saved position is read back
    # through a reload: the pin must open at the released spot, not at its start position.
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    reloaded = wait.until(lambda d: _rect_at(d, after))
    assert (reloaded["left"], reloaded["top"]) == (after["left"], after["top"]), (
        f"pin did not reopen at the released spot: {after} -> {reloaded}"
    )
