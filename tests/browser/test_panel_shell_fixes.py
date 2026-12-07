"""Browser proof: the panel tab bar marks only the current tab active, and the scan strip separates its parts.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core, the lesson page and the panel).
"""

from __future__ import annotations

import re
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

LESSON_PATH = "/lesson.html"
TAB_ORDER = ["scan", "review", "courses", "tracks", "settings"]
TAB_SELECTOR = "nav.tabs wa-tab"
# The active flag and aria-selected of each wa-tab, in bar order (the selector is the script argument).
TAB_STATE_SCRIPT = """
return [...document.querySelectorAll(arguments[0])].map((tab) => [tab.active === true, tab.getAttribute('aria-selected')]);
"""
CLICK_TAB_SCRIPT = """
document.querySelector(arguments[0]).click();
return true;
"""
STRIP_TEXT_SCRIPT = """
const strip = document.querySelector('.scan-strip');
return strip ? strip.textContent : null;
"""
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
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
# One scan chunk, done, answered by one provider: the strip then shows state, chunk and model.
STUB_CONCEPT = {
    "word": "pan",
    "conceptId": 7,
    "label": "pan",
    "definition": "a cooking pan",
    "state": "new",
    "candidates": [],
}
STUB_ROUTES = {
    "/scan/classification": {
        "area_id": 1,
        "topic_id": 1,
        "area": "cooking",
        "topic": "pan",
        "candidates": [],
    },
    "/jobs": {"id": 1},
    "/jobs/1": {
        "status": "done",
        "output": {"blocks": [{"blockId": 0, "concepts": [STUB_CONCEPT]}]},
    },
}


def _open_connected_panel(driver: Any, browser_name: str, base_url: str) -> None:
    seed_session(driver, base_url)
    grant_host_permission(driver, base_url)
    driver.get(panel_url(browser_name))


def test_tab_bar_marks_only_the_current_tab_active(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    with stub_core({}) as base_url:
        _open_connected_panel(driver, browser_name, base_url)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TAB_SELECTOR}')"))
        for tab in ["courses", "tracks", "settings", "scan"]:
            driver.execute_script(CLICK_TAB_SCRIPT, f"{TAB_SELECTOR}.tab-{tab}")
            wait.until(
                lambda d, tab=tab: d.execute_script(
                    f"return document.querySelector('{TAB_SELECTOR}.tab-{tab}').active === true"
                )
            )
            states = driver.execute_script(TAB_STATE_SCRIPT, TAB_SELECTOR)
            active = [name for name, (is_active, _) in zip(TAB_ORDER, states) if is_active]
            selected = [name for name, (_, aria) in zip(TAB_ORDER, states) if aria == "true"]
            assert active == [tab], tab
            assert selected == [tab], tab


def test_scan_strip_separates_state_and_chunk(
    browser_name: str, driver: Any, page_server: str
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    with stub_core(STUB_ROUTES) as base_url:
        _open_connected_panel(driver, browser_name, base_url)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')")
        )
        reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, LESSON_PATH)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        wait.until(
            lambda d: d.execute_script("return !!document.querySelector('.scan-strip-chunk')")
        )
        text = driver.execute_script(STRIP_TEXT_SCRIPT)
    # State and chunk parts must be separated by at least one non-word character, not glued together.
    assert re.search(r"\w\W+chunk 1 of 1", text), text
