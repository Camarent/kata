"""Browser proof: the Scan tab's sort row stays inside the viewport and the Scan page button sits left of the selects.

At 390 px and at a desktop width the scan toolbar is read: the Scan page button, the sort row and the key
select boxes. The sort row passes when it stays inside the horizontal viewport and the button's right edge
does not pass the key select's left edge. Runs once per browser (browser_name param, see conftest.py) and
per width. A missing browser, driver or selenium skips that case; nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

LESSON_PATH = "/lesson.html"
ACTIVE_TAB_SELECTOR = "nav.tabs wa-tab[aria-current]"
WIDTHS = [(390, 844), (1280, 800)]
# Toolbar geometry: button box, sort-row box, key-select box and the viewport width, or null when absent.
SORT_ROW_SCRIPT = """
const toolbar = document.querySelector('.scan-toolbar');
const scan = toolbar && toolbar.querySelector('.scan-page');
const row = toolbar && toolbar.querySelector('.sort-row');
const keySelect = row && row.querySelector('.sort-key');
if (!scan || !row || !keySelect) return null;
const scanBox = scan.getBoundingClientRect();
const rowBox = row.getBoundingClientRect();
const keyBox = keySelect.getBoundingClientRect();
return {
  innerWidth: window.innerWidth,
  scanRight: scanBox.right,
  keyLeft: keyBox.left,
  rowLeft: rowBox.left,
  rowRight: rowBox.right,
  sameRow: scanBox.bottom > rowBox.top && rowBox.bottom > scanBox.top,
};
"""


# Text lines of the Scan page button, the sort controls' tops and the panel viewport width.
SCAN_PAGE_LINES_SCRIPT = """
const toolbar = document.querySelector('.scan-toolbar');
const scan = toolbar && toolbar.querySelector('.scan-page');
const row = toolbar && toolbar.querySelector('.sort-row');
if (!scan || !row || row.children.length === 0) return null;
const range = document.createRange();
range.selectNodeContents(scan);
const lineTops = new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top)));
const controlTops = Array.from(row.children).map((c) => c.getBoundingClientRect().top);
const rowBox = row.getBoundingClientRect();
return {
  innerWidth: window.innerWidth,
  scanLines: lineTops.size,
  controlSpread: Math.max(...controlTops) - Math.min(...controlTops),
  rowLeft: rowBox.left,
  rowRight: rowBox.right,
  scanWhiteSpace: getComputedStyle(scan).whiteSpace,
  toolbarFlexWrap: getComputedStyle(toolbar).flexWrap,
};
"""


def _open_connected_panel(driver: Any, browser_name: str, page_server: str, width: int, height: int) -> None:
    """Opens the connected panel in a window sized to the given viewport; returns once the active tab has rendered."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, width, height)
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    # The panel opens in a window of its own: size its viewport again, firefox keeps a narrower one.
    set_viewport(driver, width, height)
    with stub_core({}) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{ACTIVE_TAB_SELECTOR}')")
        )


# Sort controls' computed gap and key padding against the space tokens the compact rule uses: a probe node
# takes the same token values, so the expected px come from the theme and not from a fixed number.
SORT_CONTROL_TOKENS_SCRIPT = """
const toolbar = document.querySelector('.scan-toolbar');
const control = toolbar && toolbar.querySelector('.sort-control');
const keySelect = toolbar && toolbar.querySelector('.sort-key');
if (!control || !keySelect) return null;
const probe = document.createElement('div');
document.body.appendChild(probe);
probe.style.gap = 'var(--space-0-5)';
probe.style.paddingLeft = 'var(--space-1)';
const expected = getComputedStyle(probe);
const result = {
  gap: getComputedStyle(control).gap,
  keyPadding: getComputedStyle(keySelect).paddingLeft,
  expectedGap: expected.gap,
  expectedPadding: expected.paddingLeft,
};
probe.remove();
return result;
"""


def test_scan_sort_controls_use_compact_tokens_at_390(
    browser_name: str, driver: Any, page_server: str
) -> None:
    _open_connected_panel(driver, browser_name, page_server, 390, 844)
    geometry = driver.execute_script(SORT_CONTROL_TOKENS_SCRIPT)
    assert geometry is not None, "no .scan-toolbar with .sort-control and .sort-key on the Scan tab"
    assert geometry["gap"] == geometry["expectedGap"], geometry
    assert geometry["keyPadding"] == geometry["expectedPadding"], geometry


@pytest.mark.parametrize("width,height", WIDTHS)
def test_scan_sort_row_inside_viewport(
    browser_name: str, driver: Any, page_server: str, width: int, height: int
) -> None:
    _open_connected_panel(driver, browser_name, page_server, width, height)
    geometry = driver.execute_script(SORT_ROW_SCRIPT)
    assert geometry is not None, "no .scan-toolbar with .scan-page and .sort-row .sort-key on the Scan tab"
    assert geometry["rowLeft"] >= 0 and geometry["rowRight"] <= geometry["innerWidth"], geometry
    assert geometry["sameRow"], geometry
    assert geometry["scanRight"] <= geometry["keyLeft"], geometry


def test_scan_page_one_line_and_sort_row_inside_viewport_at_360(
    browser_name: str, driver: Any, page_server: str
) -> None:
    _open_connected_panel(driver, browser_name, page_server, 360, 740)
    geometry = driver.execute_script(SCAN_PAGE_LINES_SCRIPT)
    assert geometry is not None, "no .scan-toolbar with .scan-page and a .sort-row with controls on the Scan tab"
    # Each rule is pinned on its own: at 360 the layout alone does not show a missing nowrap or flex-wrap.
    assert geometry["scanWhiteSpace"] == "nowrap", geometry
    assert geometry["toolbarFlexWrap"] == "wrap", geometry
    assert geometry["scanLines"] == 1, geometry
    assert geometry["controlSpread"] <= 1, geometry
    assert geometry["rowLeft"] >= 0 and geometry["rowRight"] <= geometry["innerWidth"], geometry
