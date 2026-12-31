"""Browser edges: no visible input, select, textarea or button touches the panel's left or right edge.

Runs once per browser (browser_name param, see conftest.py) and per width. The panel is opened on its
sign-in view, then with a seeded session and the stub core: each tab of the tab bar is opened in turn.
Every screen is measured at each width (320 and 600). A control whose box is within EDGE_GAP_PX of the
viewport's left or right edge, and a screen whose document is wider than its viewport, fails the test. A screenshot of each screen is saved under the test's
tmp_path (pytest removes its old run dirs).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url, wait_for_signed_in_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

NARROW_WIDTH = 320
WIDE_WIDTH = 600
WINDOW_HEIGHT = 800
# A control closer than this to the viewport edge (in px) counts as touching it.
EDGE_GAP_PX = 8
# Window size includes browser chrome, so the requested width is only approximate: fit_viewport
# resizes by the difference until innerWidth matches. Tries are capped so a stuck browser fails.
VIEWPORT_FIT_TRIES = 5
# Tab ids in TAB_NAMES order: scan, review, today, tracks. TABS in
# extension/src/ui/panel/TabBar.tsx lists the same ids in bar order (today, scan, tracks,
# review) with the labels Today, This page, Goals, Library. Each wa-tab has the class tab-<name>.
TAB_NAMES = ["scan", "review", "today", "tracks"]
# Settings has no tab: the panel header button opens it and the tab bar leaves the screen.
SETTINGS_BUTTON_SELECTOR = ".panel-head wa-button.open-settings"
TAB_BAR_SELECTOR = "nav.tabs"
TAB_SELECTOR = "nav.tabs wa-tab.tab-{name}"
SIGNIN_SCREEN = "signin"
# Visible form controls with their measured box. Hidden elements have an empty box and are left out.
CONTROLS_JS = """
const out = [];
for (const el of document.querySelectorAll('input, select, textarea, button, wa-input, wa-button')) {
  const box = el.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) continue;
  out.push({
    tag: el.tagName.toLowerCase(),
    label: (el.textContent || el.getAttribute('aria-label') || el.getAttribute('name') || '').trim(),
    left: box.left,
    right: box.right,
  });
}
return { innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, controls: out };
"""
# Stub core routes: no concept marks and no review concepts, so the Review tab loads (an empty review list)
# instead of failing.
STUB_ROUTES: dict[str, Any] = {"/concepts/marks": [], "/v1/review/concepts": []}
TAB_ACTIVE_JS = """
const tab = document.querySelector(arguments[0]);
return tab !== null && tab.getAttribute('aria-current') === 'page';
"""


def edge_offenders(measure: dict[str, Any], gap: int) -> list[dict[str, Any]]:
    """Controls whose box is within gap px of the viewport's left or right edge."""
    right_limit = measure["innerWidth"] - gap
    return [c for c in measure["controls"] if c["left"] < gap or c["right"] > right_limit]


def fit_viewport(driver: Any, width: int) -> None:
    """Size the window so the page's innerWidth equals width (window size includes browser chrome)."""
    driver.set_window_size(width, WINDOW_HEIGHT)
    inner = driver.execute_script("return window.innerWidth")
    for _ in range(VIEWPORT_FIT_TRIES):
        if inner == width:
            return
        outer = driver.get_window_size()["width"]
        driver.set_window_size(outer + width - inner, WINDOW_HEIGHT)
        inner = driver.execute_script("return window.innerWidth")
    assert inner == width, f"viewport innerWidth is {inner}px, wanted {width}px"


def check_screen(
    driver: Any, screen: str, width: int, shot_dir: Path, problems: dict[str, Any]
) -> None:
    """Save a screenshot of the current screen and record its controls that touch an edge."""
    measure = driver.execute_script(CONTROLS_JS)
    assert measure["innerWidth"] == width, (
        f"{screen}: viewport innerWidth is {measure['innerWidth']}px, wanted {width}px"
    )
    assert measure["controls"], f"{screen} at {width}px: no visible control to measure"
    offenders = edge_offenders(measure, EDGE_GAP_PX)
    overflow = measure["scrollWidth"] > measure["innerWidth"]
    if offenders or overflow:
        problems[f"{screen}@{width}"] = {
            "innerWidth": measure["innerWidth"],
            "scrollWidth": measure["scrollWidth"],
            "controls": offenders,
        }
    shot = shot_dir / f"{screen}-{width}.png"
    shot.write_bytes(driver.get_screenshot_as_png())


def open_tab(driver: Any, name: str) -> None:
    """Click the tab button and wait until the panel marks it as the current page."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    exceptions = pytest.importorskip("selenium.common.exceptions")
    selector = TAB_SELECTOR.format(name=name)
    driver.find_element("css selector", selector).click()
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    try:
        wait.until(lambda d: d.execute_script(TAB_ACTIVE_JS, selector))
    except exceptions.TimeoutException as err:
        bar = driver.execute_script(
            f"return document.querySelector('{TAB_BAR_SELECTOR}')?.outerHTML ?? null"
        )
        raise AssertionError(f"tab {name} not current after click: {bar}") from err


@pytest.mark.parametrize("width", [NARROW_WIDTH, WIDE_WIDTH])
def test_no_control_touches_panel_edge(
    browser_name: str, driver: Any, tmp_path: Path, width: int
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    fit_viewport(driver, width)
    open_panel(driver, browser_name)
    problems: dict[str, Any] = {}
    check_screen(driver, SIGNIN_SCREEN, width, tmp_path, problems)
    with stub_core(STUB_ROUTES) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait_for_signed_in_panel(driver)
        for name in TAB_NAMES:
            open_tab(driver, name)
            check_screen(driver, name, width, tmp_path, problems)
        driver.find_element("css selector", SETTINGS_BUTTON_SELECTOR).click()
        wait.until(
            lambda d: d.execute_script("return !!document.querySelector('section.settings-home')")
        )
        check_screen(driver, "settings", width, tmp_path, problems)
    assert not problems, (
        f"controls within {EDGE_GAP_PX}px of the panel edge or a sideways scroll: {problems}"
    )
