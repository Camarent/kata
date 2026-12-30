"""Browser controls: Tab visits the controls in visual order with a visible focus ring, and every enabled
button and link reacts (a DOM change, a navigation or a new tab).

Runs once per browser (browser_name param, see conftest.py) at two window widths, 390 and 1280. The views are
the sign-in view (signed out) and the signed-in tabs and settings (stub core, see panel_page.py and
signed_in.py). A control that does nothing fails the test with its label.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.shots import set_viewport
from browser.stub_core import stub_core

NARROW_WIDTH = 390
WIDE_WIDTH = 1280
WINDOW_HEIGHT = 800
WIDTHS = [NARROW_WIDTH, WIDE_WIDTH]
# Tab order rows: controls whose tops fall in the same band of this many pixels count as one visual row.
ROW_BAND_PX = 16
# Upper bound on Tab presses; a cycle through the page returns to the first control well before this.
MAX_TAB_PRESSES = 200

SIGNIN_VIEW = "signin"
SETTINGS_VIEW = "settings"
SIGNED_IN_TABS = ["scan", "tracks", SETTINGS_VIEW]
VIEWS = [SIGNIN_VIEW, *SIGNED_IN_TABS]
TAB_BAR_SELECTOR = "nav.tabs"
TAB_SELECTOR = "nav.tabs wa-tab.tab-{name}"
SETTINGS_BUTTON_SELECTOR = ".panel-head wa-button.open-settings"
SETTINGS_HOME_SELECTOR = "section.settings-home"
TAB_ACTIVE_JS = """
const tab = document.querySelector(arguments[0]);
return tab !== null && tab.getAttribute('aria-current') === 'page';
"""
# Stub core routes: no concept marks, so the Review and Courses tabs load instead of failing; no ignored
# concepts, so the Ignored words and topics button opens its list instead of a refused load.
STUB_ROUTES = {"/concepts/marks": [], "/concepts/ignored": []}

# A control shows focus when it or the element its shadow root has focus paints an outline or a box-shadow.
RING_JS = """
function ringed(el) {
  for (let cur = el; cur; cur = cur.shadowRoot ? cur.shadowRoot.activeElement : null) {
    const cs = getComputedStyle(cur);
    if (cs.boxShadow !== 'none') return true;
    if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) return true;
  }
  return false;
}
function labelOf(el) {
  return (el.textContent || el.getAttribute('aria-label') || el.tagName).trim();
}
"""
BLUR_JS = "if (document.activeElement) { document.activeElement.blur(); }"
# The focused element after one Tab press, or null when focus is on the document body.
FOCUS_STEP_JS = (
    RING_JS
    + """
const el = document.activeElement;
if (!el || el === document.body) return null;
const box = el.getBoundingClientRect();
return { label: labelOf(el), top: box.top, left: box.left, ringed: ringed(el) };
"""
)
# Enabled, visible buttons and links, in document order. A link to the current page is not a control that
# navigates, so it is left out. Shared by the label read and the click, so the indices match.
ENABLED_JS = """
const enabled = [];
for (const el of document.querySelectorAll('button, a[href], wa-button')) {
  const box = el.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) continue;
  if (el.disabled || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') continue;
  if (el.getAttribute('aria-current') === 'page') continue;
  enabled.push(el);
}
"""
ENABLED_LABELS_JS = RING_JS + ENABLED_JS + "return enabled.map((el) => labelOf(el));"
# Installs a light-DOM mutation counter once per page, resets it, then clicks the control at arguments[0].
CLICK_JS = (
    RING_JS
    + ENABLED_JS
    + """
if (!window.__kataProbe) {
  window.__kataProbe = { changes: 0 };
  new MutationObserver(() => { window.__kataProbe.changes += 1; }).observe(document.body, {
    subtree: true, childList: true, attributes: true, characterData: true,
  });
}
window.__kataProbe.changes = 0;
enabled[arguments[0]].click();
return true;
"""
)
# True once the clicked control changed the DOM or moved the page to another URL.
REACTED_JS = """
return (window.__kataProbe && window.__kataProbe.changes > 0) || window.location.href !== arguments[0];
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


def go_to_view(driver: Any, browser_name: str, view: str) -> None:
    """Load the panel on one view: the sign-in view when signed out, else a signed-in tab or settings."""
    if view == SIGNIN_VIEW:
        open_panel(driver, browser_name)
        return
    driver.get(panel_url(browser_name))
    wait_for_tab_bar(driver)
    if view == SETTINGS_VIEW:
        click_settings(driver)
    else:
        click_tab(driver, view)


def focus_walk(driver: Any) -> list[dict[str, Any]]:
    """Press Tab from the top of the page; stop when focus returns to the first control or leaves the page."""
    action_chains = pytest.importorskip("selenium.webdriver").ActionChains
    keys = pytest.importorskip("selenium.webdriver.common.keys").Keys
    # A click leaves focus on the control it clicked: blur it so the walk starts at the top of the page.
    driver.execute_script(BLUR_JS)
    stops: list[dict[str, Any]] = []
    for _ in range(MAX_TAB_PRESSES):
        action_chains(driver).send_keys(keys.TAB).perform()
        stop = driver.execute_script(FOCUS_STEP_JS)
        if stop is None:
            # Focus left the page (browser UI) after at least one control: the page's Tab order is done.
            if stops:
                return stops
            continue
        if stops and stop == stops[0]:
            return stops
        stops.append(stop)
    raise AssertionError(
        f"Tab neither cycled nor left the page in {MAX_TAB_PRESSES} presses; "
        f"last stops: {[s['label'] for s in stops[-5:]]}"
    )


def first_out_of_order(stops: list[dict[str, Any]]) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """Return the first adjacent pair where the Tab order goes back up or left, or None when it is visual."""

    def position(stop: dict[str, Any]) -> tuple[int, float]:
        return (int(stop["top"] // ROW_BAND_PX), stop["left"])

    for before, after in zip(stops, stops[1:], strict=False):
        if position(after) < position(before):
            return before, after
    return None


def control_reacted(driver: Any, url_before: str, handles_before: int) -> bool:
    """Wait until the control changed the DOM, the URL or opened a new tab; False when nothing changed in time.

    A target=_blank link opens a new window and leaves this one on the same URL, so a new window handle counts.
    """
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    timeout = pytest.importorskip("selenium.common.exceptions").TimeoutException
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    try:
        wait.until(
            lambda d: (
                d.execute_script(REACTED_JS, url_before) or len(d.window_handles) > handles_before
            )
        )
    except timeout:
        return False
    return True


def close_extra_tabs(driver: Any, keep: str) -> None:
    """Close every window but `keep` and switch back to it, so a new tab from one click does not pile up."""
    for handle in list(driver.window_handles):
        if handle != keep:
            driver.switch_to.window(handle)
            driver.close()
    driver.switch_to.window(keep)


@pytest.mark.parametrize("view", VIEWS)
@pytest.mark.parametrize("width", WIDTHS)
def test_tab_order_is_visual_and_focus_is_ringed(
    browser_name: str, driver: Any, width: int, view: str
) -> None:
    set_viewport(driver, width, WINDOW_HEIGHT)
    with stub_core(STUB_ROUTES) as base_url:
        open_panel(driver, browser_name)
        if view != SIGNIN_VIEW:
            seed_session(driver, base_url)
            grant_host_permission(driver, base_url)
        go_to_view(driver, browser_name, view)
        stops = focus_walk(driver)
    assert stops, f"{view} at {width}px: Tab reached no control"
    unringed = [stop["label"] for stop in stops if not stop["ringed"]]
    assert not unringed, f"{view} at {width}px: focused without outline or box-shadow: {unringed}"
    out_of_order = first_out_of_order(stops)
    assert out_of_order is None, f"{view} at {width}px: Tab order not visual, {out_of_order}"


@pytest.mark.parametrize("view", VIEWS)
@pytest.mark.parametrize("width", WIDTHS)
def test_enabled_controls_trigger_a_message_or_navigation(
    browser_name: str, driver: Any, width: int, view: str
) -> None:
    set_viewport(driver, width, WINDOW_HEIGHT)
    with stub_core(STUB_ROUTES) as base_url:
        open_panel(driver, browser_name)
        if view != SIGNIN_VIEW:
            seed_session(driver, base_url)
            grant_host_permission(driver, base_url)
        go_to_view(driver, browser_name, view)
        labels = driver.execute_script(ENABLED_LABELS_JS)
        assert labels, f"{view} at {width}px: no enabled button or link"
        dead: list[str] = []
        main_window = driver.current_window_handle
        for index, label in enumerate(labels):
            # Reload the view before each click: a control that navigates away leaves the view behind.
            go_to_view(driver, browser_name, view)
            url_before = driver.current_url
            handles_before = len(driver.window_handles)
            driver.execute_script(CLICK_JS, index)
            if not control_reacted(driver, url_before, handles_before):
                dead.append(label)
            close_extra_tabs(driver, main_window)
    assert not dead, f"{view} at {width}px: enabled controls that do nothing: {dead}"
