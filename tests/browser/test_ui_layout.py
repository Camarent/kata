"""Browser layout: the side panel fits its width, scan rows clamp to two lines, touch targets are 36px.

Runs once per browser (browser_name param, see conftest.py). The panel is opened on its sign-in view,
the first view with no session. The window is resized to the panel width and to a narrow width; the
page must not scroll sideways at either. Scan rows use the `clamp2` class (extension/src/ui/panelCss.ts);
a row with a long label, built like the scan view, is injected and must render at most two lines tall. Every visible
button and link must measure at least 36px by 36px (the touch target size in panelCss.ts), on the sign-in view
and on the signed-in tabs (scan, courses, settings). The sign-in form must sit inside the viewport horizontally.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

# Panel width the layout is checked at (the window width; panelCss.ts sets no `.panel` width).
PANEL_WIDTH = 360
# A narrow phone-like width below the panel width.
NARROW_WIDTH = 320
WINDOW_HEIGHT = 800
MIN_TARGET_PX = 36
# Sub-pixel rounding allowance for the two-line height check.
HEIGHT_TOLERANCE_PX = 1
# Injected scan row: a long label that must be clamped, measured against a one-line probe.
LONG_LABEL = " ".join(["scanned-concept-with-a-very-long-name"] * 12)
INJECT_ROW_JS = """
// Same markup as the scan view (extension/src/ui/panel/scanResults.ts): ul.rows > li.rrow > span.nm.clamp2.
// arguments[1] is the label span class list, read from scanResults.ts by the test.
const labelClass = arguments[1];
const list = document.createElement('ul');
list.id = 'layout-rows';
list.className = 'rows';
function addRow(label, cls) {
  const item = document.createElement('li');
  item.className = 'rrow';
  const nm = document.createElement('span');
  nm.className = cls;
  nm.textContent = label;
  const badge = document.createElement('span');
  badge.className = 'badge sg new';
  badge.textContent = 'New';
  item.append(nm, badge);
  list.append(item);
  return nm;
}
const host = document.body;
host.append(list);
const probe = addRow('Line', 'nm');
const row = addRow(arguments[0], labelClass);
return {
  oneLine: probe.getBoundingClientRect().height,
  twoLineMax: row.getBoundingClientRect().height,
};
"""
REMOVE_ROW_JS = """
document.getElementById('layout-rows')?.remove();
"""
# The scan view builds each label as `el("span", row.label, "nm clamp2")`; the test reads that class list
# from the source, so dropping `clamp2` there turns the test red.
SCAN_RESULTS_TS = Path(__file__).resolve().parents[2] / "extension/src/ui/panel/scanResults.ts"
LABEL_CLASS_RE = re.compile(r'h\("span", \{ class: "([^"]+)" \}, (?:displayLabel\()?row\.label\)')
# Signed-in views: the tab bar entries, each wa-tab has the class tab-<name> (extension/src/ui/panel/TabBar.tsx TABS).
# Settings is not a tab: the panel header button opens it.
SIGNIN_VIEW = "signin"
SETTINGS_VIEW = "settings"
SIGNED_IN_TABS = ["scan", "courses", SETTINGS_VIEW]
TARGET_VIEWS = [SIGNIN_VIEW, *SIGNED_IN_TABS]
TAB_BAR_SELECTOR = "nav.tabs"
TAB_SELECTOR = "nav.tabs wa-tab.tab-{name}"
SETTINGS_BUTTON_SELECTOR = ".panel-head wa-button.open-settings"
SETTINGS_HOME_SELECTOR = "section.settings-home"
TAB_ACTIVE_JS = """
const tab = document.querySelector(arguments[0]);
return tab !== null && tab.getAttribute('aria-current') === 'page';
"""
# Stub core routes: no concept marks, so the Review and Courses tabs load instead of failing.
STUB_ROUTES = {"/concepts/marks": []}
# The sign-in form on the panel's first view.
PANEL_BOX_JS = """
const form = document.querySelector('form.signin');
if (!form) return null;
const box = form.getBoundingClientRect();
return {
  left: box.left, right: box.right, width: box.width, height: box.height, innerWidth: window.innerWidth,
};
"""


def scan_label_class() -> str:
    match = LABEL_CLASS_RE.search(SCAN_RESULTS_TS.read_text())
    assert match, f"scan row label span not found in {SCAN_RESULTS_TS}"
    return match.group(1)


# Sideways scroll: the document is wider than its viewport.
SCROLL_JS = """
const root = document.documentElement;
return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
"""
# Visible buttons and links with their measured size. Hidden elements have an empty box and are left out.
TARGETS_JS = """
const out = [];
for (const el of document.querySelectorAll('button, a[href], wa-button')) {
  const box = el.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) continue;
  out.push({ label: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim(), width: box.width, height: box.height });
}
return out;
"""


def wait_for_tab_bar(driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TAB_BAR_SELECTOR}')"))


def click_tab(driver: Any, name: str) -> None:
    """Click the tab button and wait until the panel marks it as the current page."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    selector = TAB_SELECTOR.format(name=name)
    driver.find_element("css selector", selector).click()
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(TAB_ACTIVE_JS, selector))


def click_settings(driver: Any) -> None:
    """Click the header Settings button and wait until the settings home is drawn."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    driver.find_element("css selector", SETTINGS_BUTTON_SELECTOR).click()
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(
        lambda d: d.execute_script(f"return !!document.querySelector('{SETTINGS_HOME_SELECTOR}')")
    )


def signed_in_targets(driver: Any, browser_name: str, tab: str) -> list[dict[str, Any]]:
    """Open the panel signed in with a stub core, click the tab, and measure its visible targets."""
    open_panel(driver, browser_name)
    with stub_core(STUB_ROUTES) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait_for_tab_bar(driver)
        if tab == SETTINGS_VIEW:
            click_settings(driver)
        else:
            click_tab(driver, tab)
        return driver.execute_script(TARGETS_JS)


def visible_targets(driver: Any, browser_name: str, view: str) -> list[dict[str, Any]]:
    """Measured buttons and links on the sign-in view, or on a signed-in tab."""
    if view == SIGNIN_VIEW:
        open_panel(driver, browser_name)
        return driver.execute_script(TARGETS_JS)
    return signed_in_targets(driver, browser_name, view)


@pytest.mark.parametrize("width", [PANEL_WIDTH, NARROW_WIDTH])
def test_panel_does_not_scroll_sideways(browser_name: str, driver: Any, width: int) -> None:
    driver.set_window_size(width, WINDOW_HEIGHT)
    open_panel(driver, browser_name)
    scroll = driver.execute_script(SCROLL_JS)
    assert scroll["scrollWidth"] <= scroll["clientWidth"], f"width {width}px: {scroll}"


def test_scan_rows_clamp_to_two_lines(browser_name: str, driver: Any) -> None:
    driver.set_window_size(PANEL_WIDTH, WINDOW_HEIGHT)
    open_panel(driver, browser_name)
    heights = driver.execute_script(INJECT_ROW_JS, LONG_LABEL, scan_label_class())
    try:
        assert heights["twoLineMax"] <= 2 * heights["oneLine"] + HEIGHT_TOLERANCE_PX, heights
    finally:
        driver.execute_script(REMOVE_ROW_JS)


@pytest.mark.parametrize("view", TARGET_VIEWS)
def test_touch_targets_are_36px(browser_name: str, driver: Any, view: str) -> None:
    driver.set_window_size(PANEL_WIDTH, WINDOW_HEIGHT)
    targets = visible_targets(driver, browser_name, view)
    assert targets, f"{view}: no visible button or link"
    small = [t for t in targets if t["width"] < MIN_TARGET_PX or t["height"] < MIN_TARGET_PX]
    assert not small, f"{view}: {small}"


@pytest.mark.parametrize("width", [PANEL_WIDTH, NARROW_WIDTH])
def test_signin_form_sits_in_viewport(browser_name: str, driver: Any, width: int) -> None:
    driver.set_window_size(width, WINDOW_HEIGHT)
    open_panel(driver, browser_name)
    box = driver.execute_script(PANEL_BOX_JS)
    assert box is not None, "no sign-in form on the panel view"
    assert box["height"] > 0, box
    # Compare with the viewport (innerWidth), not the requested window width.
    assert box["left"] >= 0 and box["right"] <= box["innerWidth"], (
        f"width {width}px: sign-in form box {box}"
    )
