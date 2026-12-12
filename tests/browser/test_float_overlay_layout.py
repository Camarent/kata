"""Overlap proof in a browser: the block menu clears the section quiz pin, the exam unreadable notice
clears the float pin at 390px, and the overlay text is light on the dark plugin theme.

The page is sample.html with the harness bundle (tests/browser/harness/entry.ts) and ?overlays=1, which
mounts the section quiz pin, the exam unreadable notice and a block menu under the same block. Runs once
per browser (browser_name param, see conftest.py). Every rect is read through deep_find, since the overlays
sit in open shadow roots. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser import test_ui_flow
from browser.panel_page import deep_find
from browser.waits import wait_until

# The sample_site fixture (sample.html served with the harness bundle) is shared with test_ui_flow.
sample_site = test_ui_flow.sample_site
PIN = test_ui_flow.PIN

# Viewports the overlap is checked at: the narrow phone width and a desktop width.
NARROW_WIDTH = 390
DESKTOP_WIDTH = 1280
WINDOW_HEIGHT = 800
WAIT_SECONDS = 10
OVERLAY_PATH = "/sample.html?overlays=1"
DARK_PATH = "/sample.html?overlays=1&theme=dark"
BLOCK_MENU_SELECTOR = ".kata-block-menu"
QUIZ_PIN_SELECTOR = ".kata-quiz-pin"
UNREADABLE_SELECTOR = "#kata-exam-unreadable"
HEADING_SELECTOR = ".kata-block-menu h2"
# --color-text of the dark tokens (extension/src/ui/tokens.ts, :root[data-theme="dark"]), #e6e9ee.
DARK_TEXT_RGB = "rgb(230, 233, 238)"
RECT_JS = """
const r = arguments[0].getBoundingClientRect();
return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
"""
COLOR_JS = "return getComputedStyle(arguments[0]).color;"


def _rect(driver: Any, css: str) -> dict[str, float]:
    element = deep_find(driver, css)
    assert element is not None, f"no element matches {css}"
    rect: dict[str, float] = driver.execute_script(RECT_JS, element)
    return rect


def _intersects(a: dict[str, float], b: dict[str, float]) -> bool:
    return (
        a["left"] < b["right"]
        and b["left"] < a["right"]
        and a["top"] < b["bottom"]
        and b["top"] < a["bottom"]
    )


def _open(driver: Any, base: str, path: str, width: int) -> None:
    driver.set_window_size(width, WINDOW_HEIGHT)
    driver.get(f"{base}{path}")
    wait_until(
        driver,
        WAIT_SECONDS,
        lambda d: d.execute_script("return !!document.querySelector('#h[data-ready]')"),
    )
    wait_until(driver, WAIT_SECONDS, lambda d: deep_find(d, BLOCK_MENU_SELECTOR) is not None)


@pytest.mark.parametrize("width", [NARROW_WIDTH, DESKTOP_WIDTH])
def test_block_menu_clears_quiz_pin(driver: Any, sample_site: str, width: int) -> None:
    _open(driver, sample_site, OVERLAY_PATH, width)
    menu = _rect(driver, BLOCK_MENU_SELECTOR)
    pin = _rect(driver, QUIZ_PIN_SELECTOR)
    assert not _intersects(menu, pin), f"block menu {menu} covers quiz pin {pin} at {width}px"


def test_unreadable_notice_clears_float_pin_at_390(driver: Any, sample_site: str) -> None:
    _open(driver, sample_site, OVERLAY_PATH, NARROW_WIDTH)
    notice = _rect(driver, UNREADABLE_SELECTOR)
    pin = _rect(driver, PIN)
    assert not _intersects(notice, pin), (
        f"unreadable notice {notice} covers float pin {pin} at 390px"
    )


@pytest.mark.parametrize("width", [NARROW_WIDTH, DESKTOP_WIDTH])
def test_heading_is_light_text_on_dark_theme(driver: Any, sample_site: str, width: int) -> None:
    _open(driver, sample_site, DARK_PATH, width)
    heading = deep_find(driver, HEADING_SELECTOR)
    assert heading is not None, f"no card heading matches {HEADING_SELECTOR}"
    color: str = driver.execute_script(COLOR_JS, heading)
    assert color == DARK_TEXT_RGB, f"heading colour {color} at {width}px, expected {DARK_TEXT_RGB}"
