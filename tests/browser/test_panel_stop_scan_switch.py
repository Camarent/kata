"""Browser flow: at 390 px, Stop on a running page scan reads Stopped at once and stays Stopped
through tab switches; the strip never shows an interim Stopping or Scanning word.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core, the lesson page and the panel).
"""

from __future__ import annotations

import threading
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import HeldReply, stub_core

LESSON_PATH = "/lesson.html"
PANEL_WIDTH = 390
WINDOW_HEIGHT = 844
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
STRIP_STATE_SELECTOR = ".scan-strip-state"
STOP_SELECTOR = ".scan-strip button.scan-stop"
SCAN_TAB_SELECTOR = "nav.tabs wa-tab.tab-scan"
COURSES_TAB_SELECTOR = "nav.tabs wa-tab.tab-courses"
SWITCH_ROUNDS = 3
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
# The scan job never finishes, so the scan stays in flight until Stop is pressed.
RUNNING_ROUTES = {
    "/scan/classification": STUB_CLASSIFICATION,
    "/jobs": {"id": 1},
    "/jobs/1": {
        "status": "running",
        "output": {"blocks": [{"blockId": 0, "concepts": [STUB_CONCEPT]}]},
    },
}
# The lesson tab is made active, then the Scan page button is clicked; the panel scans the active tab.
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
STRIP_STATE_JS = (
    "const el = document.querySelector(arguments[0]); return el ? el.textContent.trim() : '';"
)
# Clicks a tab of the panel's tab bar by its selector.
CLICK_TAB_JS = "document.querySelector(arguments[0]).click();"


def test_stop_reads_stopped_through_tab_switches_at_390px(
    browser_name: str, driver: Any, page_server: str
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    with stub_core(RUNNING_ROUTES) as base_url:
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
            lambda d: d.execute_script(f"return !!document.querySelector('{STOP_SELECTOR}')")
        )
        # Act: press Stop on the running scan.
        driver.execute_script("document.querySelector(arguments[0]).click();", STOP_SELECTOR)
        # Assert: the strip reads Stopped at once, in one step.
        wait.until(lambda d: d.execute_script(STRIP_STATE_JS, STRIP_STATE_SELECTOR) == "Stopped")
        # Act: switch to the Courses tab and back, several times.
        seen: list[str] = []
        for _ in range(SWITCH_ROUNDS):
            driver.execute_script(CLICK_TAB_JS, COURSES_TAB_SELECTOR)
            driver.execute_script(CLICK_TAB_JS, SCAN_TAB_SELECTOR)
            seen.append(driver.execute_script(STRIP_STATE_JS, STRIP_STATE_SELECTOR))
    # Assert: after every switch the strip still reads Stopped, never an interim word.
    assert seen == ["Stopped"] * SWITCH_ROUNDS, seen


def test_stop_before_any_progress_event_reads_stopped_through_late_replies_at_390px(
    browser_name: str, driver: Any, page_server: str
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    # Arrange: the job status reply is held, so no progress event names the run until it is released.
    release_job_reply = threading.Event()
    answered_job_reply = threading.Event()
    held_routes = {
        **RUNNING_ROUTES,
        "/jobs/1": HeldReply(
            event=release_job_reply,
            timeout_seconds=PANEL_WAIT_SECONDS,
            reply=RUNNING_ROUTES["/jobs/1"],
            answered=answered_job_reply,
        ),
    }
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    seen: list[str] = []
    received: list[str] = []
    with stub_core(held_routes, received=received) as base_url:
        try:
            seed_session(driver, base_url)
            grant_host_permission(driver, base_url)
            driver.get(panel_url(browser_name))
            wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
            wait.until(
                lambda d: d.execute_script(
                    f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')"
                )
            )
            reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, LESSON_PATH)
            assert not (isinstance(reply, dict) and "error" in reply), reply
            wait.until(
                lambda d: d.execute_script(f"return !!document.querySelector('{STOP_SELECTOR}')")
            )
            # The scan job reply is held back only once the panel has asked for it: wait until the stub
            # has the held GET /jobs/1 in flight, so Stop lands while that reply is still held on every
            # browser (a slower engine may still be reading the page when the Stop button shows).
            wait.until(lambda d: "GET /jobs/1" in received)
            # Act: press Stop while the job reply is still held.
            driver.execute_script("document.querySelector(arguments[0]).click();", STOP_SELECTOR)
            # Assert: the strip reads Stopped at once, before any late event.
            wait.until(
                lambda d: d.execute_script(STRIP_STATE_JS, STRIP_STATE_SELECTOR) == "Stopped"
            )
            # Act: the late job reply arrives. Wait until the stub has written it to the panel.
            release_job_reply.set()
            assert answered_job_reply.wait(PANEL_WAIT_SECONDS), "late job reply was not sent"
            # Act: switch to the Courses tab and back, several times.
            for _ in range(SWITCH_ROUNDS):
                driver.execute_script(CLICK_TAB_JS, COURSES_TAB_SELECTOR)
                driver.execute_script(CLICK_TAB_JS, SCAN_TAB_SELECTOR)
                seen.append(driver.execute_script(STRIP_STATE_JS, STRIP_STATE_SELECTOR))
        finally:
            # Cleanup: never leave the stub's held request waiting, even when an assert fails.
            release_job_reply.set()
    # Assert: after the late reply and every switch the strip still reads Stopped.
    assert seen == ["Stopped"] * SWITCH_ROUNDS, seen
