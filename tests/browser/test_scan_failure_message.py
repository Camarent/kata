"""Browser proof: a failed scan chunk row in the real panel shows the mapped failure message, its chunk
number, a Retry button and a Details disclosure with the stored code and the provider outcomes.

The scan job fails with the code relay_timeout and two provider outcomes: the local model timed out and
no cloud key was set, so the copy is the relay_timeout_no_cloud_key row. Runs once per browser (browser_name
param, see conftest.py). A missing browser, driver or selenium skips that case; nothing here reaches beyond
127.0.0.1 (the stub core, the lesson page and the panel).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

LESSON_PATH = "/lesson.html"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
FAILED_ROW_SELECTOR = "li.scan-failed-chunk"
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
# The failed row's text and its Details, read off the row the panel draws.
FAILED_ROW_SCRIPT = """
const row = document.querySelector(arguments[0]);
if (!row) return null;
const details = row.querySelector("details.scan-failed-details");
return {
  number: row.querySelector(".scan-failed-number")?.textContent ?? null,
  reason: row.querySelector(".scan-failed-reason")?.textContent ?? null,
  retry: [...row.querySelectorAll("button")].map((b) => b.textContent),
  summary: details?.querySelector("summary")?.textContent ?? null,
  details: details?.querySelector("pre")?.textContent ?? null,
};
"""
# The job fails with a stored code and per-provider outcomes; the stub answers the same failure on every try.
FAILED_WITH_DETAIL_ROUTES = {
    "/scan/classification": {
        "area_id": 1,
        "topic_id": 1,
        "area": "cooking",
        "topic": "pan",
        "candidates": [],
    },
    "/jobs": {"id": 1},
    "/jobs/1": {
        "status": "failed",
        "output": {
            "error": "relay_timeout",
            "detail": [
                {"provider": "local", "outcome": "timeout"},
                {"provider": "anthropic", "outcome": "not_configured"},
            ],
        },
    },
}
EXPECTED_NUMBER = "chunk 1 of 1"
EXPECTED_REASON = (
    "The PC worker did not answer in time. "
    "No cloud key was set, so there was no fallback to a cloud model. "
    "Add a cloud key in Settings, then try again."
)
EXPECTED_DETAILS = "Error code: relay_timeout\nlocal: timeout\nanthropic: not_configured"


def test_failed_chunk_row_shows_mapped_message_and_details(
    browser_name: str, driver: Any, page_server: str
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    with stub_core(FAILED_WITH_DETAIL_ROUTES) as base_url:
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
            lambda d: d.execute_script(f"return !!document.querySelector('{FAILED_ROW_SELECTOR}')")
        )
        row = driver.execute_script(FAILED_ROW_SCRIPT, FAILED_ROW_SELECTOR)
    assert row is not None, "no failed chunk row"
    assert row["number"] == EXPECTED_NUMBER, row
    assert row["reason"] == EXPECTED_REASON, row
    assert "Retry" in row["retry"], row
    assert row["summary"] == "Details", row
    assert row["details"] == EXPECTED_DETAILS, row
