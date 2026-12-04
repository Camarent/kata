"""Floating menu proof: screenshots of the floating pin in both states, and a real-mouse drag.

The built content.js runs on float.html (no stub core, no harness bundle). The pin root is
`.kata-float` (extension/src/ui/card/pin.ts); its data-screen is "pin" when expanded and
"pin-collapsed" when collapsed. The shots write only when KATA_BROWSER_SHOTS_DIR is set (shots.py).
The drag moves the pin with ActionChains (click_and_hold, move_by_offset, release) and checks that
its rect moved and stays inside the window. Runs once per browser (browser_name param, see conftest.py).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from tests.browser.shots import shoot

SHOT_PLAN_PATH = Path(__file__).resolve().parent / "shot_screens.json"
SCHEMES = list(json.loads(SHOT_PLAN_PATH.read_text(encoding="utf-8"))["schemes"])
FLOAT_PATH = "/float.html"
PIN_ROOT_SELECTOR = ".kata-float"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
PIN_COLLAPSED_SELECTOR = ".kata-float[data-screen='pin-collapsed']"
COLLAPSE_BUTTON_SELECTOR = ".kata-float .x"
# The drag grip span (pin.ts, class "drag"): the only element whose pointerdown starts a drag.
DRAG_HANDLE_SELECTOR = ".kata-float .drag"
RECT_SCRIPT = "const r = document.querySelector(arguments[0]).getBoundingClientRect();return {left: r.left, top: r.top, right: r.right, bottom: r.bottom};"
WAIT_SECONDS = 10
DRAG_DX = -40
DRAG_DY = -40
SHOT_VIEWPORTS = [(390, 844), (1280, 800)]
DRAG_VIEWPORT = (1280, 800)


def _wait_for_pin(driver: Any, wait: Any, selector: str) -> None:
    wait.until(
        lambda d: d.execute_script("return !!document.querySelector(arguments[0])", selector)
    )


@pytest.mark.parametrize("color_scheme", SCHEMES, indirect=True)
@pytest.mark.parametrize("width,height", SHOT_VIEWPORTS)
def test_float_shots(
    driver: Any, page_server: str, browser_name: str, color_scheme: str, width: int, height: int
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(width, height)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
    assert len(driver.find_elements("css selector", PIN_EXPANDED_SELECTOR)) == 1
    assert driver.find_elements("css selector", PIN_COLLAPSED_SELECTOR) == []
    shoot(driver, f"float-open-{color_scheme}", browser_name, width)

    driver.find_element("css selector", COLLAPSE_BUTTON_SELECTOR).click()
    _wait_for_pin(driver, wait, PIN_COLLAPSED_SELECTOR)
    assert len(driver.find_elements("css selector", PIN_COLLAPSED_SELECTOR)) == 1
    assert driver.find_elements("css selector", PIN_EXPANDED_SELECTOR) == []
    shoot(driver, f"float-closed-{color_scheme}", browser_name, width)


def test_float_drag_moves_inside_window(driver: Any, page_server: str) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    width, height = DRAG_VIEWPORT
    driver.set_window_size(width, height)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)

    before = driver.execute_script(RECT_SCRIPT, PIN_ROOT_SELECTOR)
    grip = driver.find_element("css selector", DRAG_HANDLE_SELECTOR)
    ActionChains(driver).move_to_element(grip).click_and_hold().move_by_offset(
        DRAG_DX, DRAG_DY
    ).release().perform()
    after = driver.execute_script(RECT_SCRIPT, PIN_ROOT_SELECTOR)
    inner_width = driver.execute_script("return window.innerWidth")
    inner_height = driver.execute_script("return window.innerHeight")

    assert (after["left"], after["top"]) != (before["left"], before["top"])
    assert after["left"] >= 0 and after["top"] >= 0
    assert after["right"] <= inner_width and after["bottom"] <= inner_height
