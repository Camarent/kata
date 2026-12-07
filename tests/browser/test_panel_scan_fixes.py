"""Browser proof: at 390 px a scan-result row keeps its label clear of its action buttons, and a failed scan
shows the failed state with a Retry control.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core, the lesson page and the panel).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

LESSON_PATH = "/lesson.html"
NARROW_WIDTH = 390
NARROW_HEIGHT = 844
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
ROW_LABEL_SELECTOR = "section.scan-results li.rrow span.nm"
STRIP_STATE_SELECTOR = ".scan-strip-state"
STRIP_RETRY_SELECTOR = ".scan-strip button"
# The scan runs on the active tab: make the lesson tab active, then click the Scan page button.
ACTIVATE_LESSON_AND_SCAN = """
const done = arguments[arguments.length - 1];
const lessonPath = arguments[0];
(async () => {
  const tabs = await chrome.tabs.query({});
  const lesson = tabs.find((tab) => tab.url && tab.url.endsWith(lessonPath));
  if (!lesson) throw new Error("lesson tab not found");
  await chrome.tabs.update(lesson.id, { active: true });
  document.querySelector("section.scan-results button.scan-page").click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
# The label's box against every other visible child of its row (badge, state icons, action button).
# Returns [tag, intersects] pairs; a zero-size child (an empty note) is ignored.
LABEL_OVERLAP_SCRIPT = """
const label = document.querySelector(arguments[0]);
const row = label.closest("li.rrow");
const box = label.getBoundingClientRect();
return [...row.children]
  .filter((child) => child !== label)
  .map((child) => child.getBoundingClientRect())
  .filter((other) => other.width > 0 && other.height > 0)
  .map((other) => [
    other.left < box.right && other.right > box.left && other.top < box.bottom && other.bottom > box.top,
  ]);
"""
# The label's box against its row: width, right edge, and whether the row overflows its own box.
LABEL_FIT_SCRIPT = """
const label = document.querySelector(arguments[0]);
const row = label.closest("li.rrow");
const box = label.getBoundingClientRect();
const rowBox = row.getBoundingClientRect();
return {
  labelWidth: box.width,
  labelRight: box.right,
  rowRight: rowBox.right,
  rowScrollWidth: row.scrollWidth,
  rowClientWidth: row.clientWidth,
};
"""
# A readable label at 390 px is at least this wide; a near-zero label is the unreadable state.
MIN_LABEL_WIDTH_PX = 80
STUB_CONCEPT = {
    "word": "pan",
    "conceptId": 7,
    "label": "pan",
    "definition": "a cooking pan",
    "state": "new",
    "candidates": [],
}
STUB_CLASSIFICATION = {
    "area_id": 1,
    "topic_id": 1,
    "area": "cooking",
    "topic": "pan",
    "candidates": [],
}
ROW_ROUTES = {
    "/scan/classification": STUB_CLASSIFICATION,
    "/jobs": {"id": 1},
    "/jobs/1": {
        "status": "done",
        "output": {"blocks": [{"blockId": 0, "concepts": [STUB_CONCEPT]}]},
    },
}
# The scan job fails: the chunk is failed, so the strip must read failed and offer Retry.
FAILED_ROUTES = {
    "/scan/classification": STUB_CLASSIFICATION,
    "/jobs": {"id": 1},
    "/jobs/1": {"status": "failed"},
}


def test_row_label_clear_of_actions_at_390px(
    browser_name: str, driver: Any, page_server: str
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    driver.set_window_size(NARROW_WIDTH, NARROW_HEIGHT)
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    with stub_core(ROW_ROUTES) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')")
        )
        reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, LESSON_PATH)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{ROW_LABEL_SELECTOR}')")
        )
        overlaps = driver.execute_script(LABEL_OVERLAP_SCRIPT, ROW_LABEL_SELECTOR)
        fit = driver.execute_script(LABEL_FIT_SCRIPT, ROW_LABEL_SELECTOR)
    assert overlaps, "the row has no action or state element to compare with"
    assert not [hit for (hit,) in overlaps if hit], overlaps
    # Intersection alone misses overflow: a label pushed past the row edge is clipped, not overlapped.
    assert fit["rowScrollWidth"] <= fit["rowClientWidth"], fit
    assert fit["labelRight"] <= fit["rowRight"], fit
    assert fit["labelWidth"] >= MIN_LABEL_WIDTH_PX, fit


def test_failed_scan_shows_failed_state_and_retry(
    browser_name: str, driver: Any, page_server: str
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    with stub_core(FAILED_ROUTES) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')")
        )
        reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, LESSON_PATH)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        wait.until(
            lambda d: d.execute_script(
                f"const s = document.querySelector('{STRIP_STATE_SELECTOR}'); return !!s && s.textContent === 'Scan failed';"
            )
        )
        buttons = driver.execute_script(
            "return [...document.querySelectorAll(arguments[0])].map((b) => b.textContent);",
            STRIP_RETRY_SELECTOR,
        )
    assert "Retry" in buttons, buttons
