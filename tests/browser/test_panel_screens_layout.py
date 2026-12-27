"""Panel screens at 390px, light and dark: the scan results tab does not scroll sideways, the header buttons share
one row, the tabs sit in order scan, courses, tracks, review, the courses tab shows the shared sort control and no
select, and the sign-out confirm danger button has at least 4.5:1 contrast against its background.

Runs once per browser (browser_name param, see conftest.py) and per colour scheme (color_scheme param). The panel
is signed in against the stub core, the same way test_ui_layout.py signs it in. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import re
from typing import Any

import pytest

from browser.panel_page import (
    deep_click,
    deep_find,
    force_scheme,
    open_panel,
    panel_url,
    run_on_first_match,
    wait_for_signed_in_panel,
)
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.waits import wait_until

PANEL_WIDTH = 390
WINDOW_HEIGHT = 800
WAIT_SECONDS = 10
# Sub-pixel allowance for the header row check.
HEADER_ROW_TOLERANCE_PX = 2
# WCAG 2.2 AA contrast for normal text.
MIN_CONTRAST = 4.5
# Stub core routes: no concept marks, and one course, so the Courses tab draws its sort control (it shows
# only with at least one course).
STUB_COURSES = {
    "items": [{"id": 1, "title": "Algebra", "status": "ready", "version": 2, "concept_ids": []}],
    "limit": 5,
    "total": 1,
}
STUB_ROUTES = {"/concepts/marks": [], "/v1/courses": STUB_COURSES}
TAB_ORDER = ["scan", "courses", "tracks", "review"]
TAB_SELECTOR = "nav.tabs wa-tab.tab-{name}"
HEADER_BUTTONS_JS = """
const out = [];
for (const el of document.querySelectorAll('.panel-head wa-button')) {
  const box = el.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) continue;
  out.push({ top: box.top });
}
return out;
"""
SCROLL_JS = """
const root = document.documentElement;
return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
"""
TAB_LEFTS_JS = """
const out = [];
for (const name of arguments[0]) {
  const tab = document.querySelector('nav.tabs wa-tab.tab-' + name);
  out.push(tab ? tab.getBoundingClientRect().left : null);
}
return out;
"""
# Text colour of the button's base part, and the first non-transparent background from the button up.
CONTRAST_COLORS_JS = """
const button = el;
const base = button.shadowRoot ? button.shadowRoot.querySelector('[part="base"]') : null;
const text = getComputedStyle(base || button).color;
let background = null;
for (let node = button; node && background === null; node = node.parentElement) {
  const bg = getComputedStyle(node).backgroundColor;
  if (!/^rgba\\(\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*0\\s*\\)$/.test(bg) && bg !== 'transparent') background = bg;
}
return { text, background };
"""
RGB_RE = re.compile(r"rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)")
WHITE = (255.0, 255.0, 255.0)


def _rgb(css_colour: str | None) -> tuple[float, float, float]:
    """The red, green, blue channels of a computed rgb() or rgba() colour; white when there is none."""
    if css_colour is None:
        return WHITE
    match = RGB_RE.search(css_colour)
    assert match, f"not an rgb colour: {css_colour}"
    red, green, blue = (float(channel) for channel in match.groups())
    return red, green, blue


def _luminance(rgb: tuple[float, float, float]) -> float:
    """WCAG relative luminance of an sRGB colour with 0-255 channels."""
    channels = []
    for value in rgb:
        scaled = value / 255.0
        channels.append(scaled / 12.92 if scaled <= 0.03928 else ((scaled + 0.055) / 1.055) ** 2.4)
    red, green, blue = channels
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def _contrast(first: tuple[float, float, float], second: tuple[float, float, float]) -> float:
    lighter, darker = sorted((_luminance(first), _luminance(second)), reverse=True)
    return (lighter + 0.05) / (darker + 0.05)


def _open_signed_in(driver: Any, browser_name: str, base_url: str) -> None:
    """Sign the panel in against the stub core, then wait until its tab bar is drawn."""
    open_panel(driver, browser_name)
    seed_session(driver, base_url)
    grant_host_permission(driver, base_url)
    driver.get(panel_url(browser_name))
    wait_for_signed_in_panel(driver, WAIT_SECONDS)


def _click_tab(driver: Any, name: str) -> None:
    driver.find_element("css selector", TAB_SELECTOR.format(name=name)).click()


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_scan_results_tab_does_not_scroll_sideways_at_390(
    browser_name: str, driver: Any, color_scheme: str
) -> None:
    # set_window_size leaves firefox headless at a 192px viewport; set_viewport corrects it to 390px.
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    force_scheme(driver, browser_name, color_scheme)
    with stub_core(STUB_ROUTES) as base_url:
        _open_signed_in(driver, browser_name, base_url)
        _click_tab(driver, "scan")
        scroll = driver.execute_script(SCROLL_JS)
        assert scroll["scrollWidth"] <= scroll["clientWidth"], f"{color_scheme} 390px: {scroll}"


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_header_buttons_share_one_row_at_390(
    browser_name: str, driver: Any, color_scheme: str
) -> None:
    # set_window_size leaves firefox headless at a 192px viewport (header wraps under 360px); set_viewport gives 390px.
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    force_scheme(driver, browser_name, color_scheme)
    with stub_core(STUB_ROUTES) as base_url:
        _open_signed_in(driver, browser_name, base_url)
        buttons = driver.execute_script(HEADER_BUTTONS_JS)
        assert len(buttons) >= 2, f"{color_scheme}: header buttons {buttons}"
        tops = [button["top"] for button in buttons]
        assert max(tops) - min(tops) <= HEADER_ROW_TOLERANCE_PX, (
            f"{color_scheme}: header tops {tops}"
        )


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_tabs_are_in_order_at_390(browser_name: str, driver: Any, color_scheme: str) -> None:
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    force_scheme(driver, browser_name, color_scheme)
    with stub_core(STUB_ROUTES) as base_url:
        _open_signed_in(driver, browser_name, base_url)
        lefts = driver.execute_script(TAB_LEFTS_JS, TAB_ORDER)
        assert None not in lefts, f"{color_scheme}: missing tab in {TAB_ORDER}"
        assert lefts == sorted(lefts), (
            f"{color_scheme}: tab x positions {dict(zip(TAB_ORDER, lefts))}"
        )


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_courses_tab_sort_control_uses_only_its_two_selects_at_390(
    browser_name: str, driver: Any, color_scheme: str
) -> None:
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    force_scheme(driver, browser_name, color_scheme)
    with stub_core(STUB_ROUTES) as base_url:
        _open_signed_in(driver, browser_name, base_url)
        _click_tab(driver, "courses")
        wait_until(driver, WAIT_SECONDS, lambda d: deep_find(d, ".sort-control") is not None)
        # One page call: a redraw between finding the selects and reading them staled the elements.
        classes: list[str] = []

        def read_select_classes(d: Any) -> bool:
            names = run_on_first_match(d, "select", "return found.map((s) => s.className);")
            classes[:] = names or []
            return bool(classes)

        wait_until(driver, WAIT_SECONDS, read_select_classes)
        assert sorted(classes) == ["sort-key", "sort-order"], (
            f"{color_scheme}: courses tab selects are not the sort control pair"
        )
        assert all(
            deep_find(driver, f".sort-control select.{name}") for name in ("sort-key", "sort-order")
        ), f"{color_scheme}: a sort select is outside .sort-control"


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_sign_out_confirm_danger_button_has_contrast_at_390(
    browser_name: str, driver: Any, color_scheme: str
) -> None:
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    force_scheme(driver, browser_name, color_scheme)
    with stub_core(STUB_ROUTES) as base_url:
        _open_signed_in(driver, browser_name, base_url)
        assert deep_click(driver, ".open-settings"), "no Settings button in the panel header"
        wait_until(
            driver, WAIT_SECONDS, lambda d: deep_find(d, "section.settings-home") is not None
        )
        assert deep_click(driver, ".open-connection"), "no Connection row on the settings home"
        wait_until(driver, WAIT_SECONDS, lambda d: deep_find(d, ".sign-out") is not None)
        assert deep_click(driver, ".sign-out"), "no Sign out button on the connection page"
        wait_until(driver, WAIT_SECONDS, lambda d: deep_find(d, ".confirm-sign-out") is not None)
        colours = run_on_first_match(driver, ".confirm-sign-out", CONTRAST_COLORS_JS)
        assert colours is not None, f"{color_scheme}: no confirm sign-out button"
        ratio = _contrast(_rgb(colours["text"]), _rgb(colours["background"]))
        assert ratio >= MIN_CONTRAST, f"{color_scheme}: confirm {colours} contrast {ratio:.2f}"
