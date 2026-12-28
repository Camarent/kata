"""Browser proof: a failed scan chunk row in the real panel shows the mapped failure message, its chunk
number, a Retry button and a Details disclosure with the stored code and the provider outcomes.

A failed chunk row only draws on a partial failure (some chunks failed, some succeeded), so the scan runs
the 3-chunk page of the quality flow: chunk 1 fails and chunks 0 and 2 succeed. The failed job carries the
stored code and per-provider outcomes. The relay_timeout case maps to the relay_timeout_no_cloud_key row. The
cost_cap case carries a code the panel copy does not map yet; its row must still show text, not blank. Runs
once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium skips that
case; nothing here reaches beyond 127.0.0.1 (the stub core, the page and the panel).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import FailedJob, scan_job_routes, stub_core

PAGE_PATH = "/scan_quality.html"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
FAILED_ROW_SELECTOR = "li.scan-failed-chunk"
# The scan runs on the active tab: make the page tab active, then click the Scan page button.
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
PARTIAL_CLASSIFY = {
    "areaId": 1,
    "topicId": 1,
    "area": "physics",
    "topic": "Virtual machines",
    "candidates": [],
    "picks": [0, 1, 2],
}
PARTIAL_WORDS = ("Heat", "memory", "disk")
# The chunk id is the block id; this chunk fails, the others succeed.
FAILED_CHUNK = 1
EXPECTED_NUMBER = "Part 2 of 3"
RELAY_TIMEOUT_FAILURE = FailedJob(
    {
        "error": "relay_timeout",
        "detail": [
            {"provider": "local", "outcome": "timeout"},
            {"provider": "anthropic", "outcome": "not_configured"},
        ],
    }
)
COST_CAP_FAILURE = FailedJob({"error": "cost_cap", "detail": []})
EXPECTED_REASON = (
    "The PC worker did not answer in time. "
    "No cloud model was set up, so there was no fallback to a cloud model. "
    "Set up a cloud model under Cloud models in Settings, then try again."
)
EXPECTED_DETAILS = (
    "Error code: relay_timeout\nlocal: timeout\nanthropic: not_configured\nPart: 2 of 3"
)


def _chunk_output(chunk: int, failure: FailedJob) -> Any:
    if chunk == FAILED_CHUNK:
        return failure
    concept = {
        "word": PARTIAL_WORDS[chunk],
        "conceptId": 7 + chunk,
        "label": PARTIAL_WORDS[chunk].capitalize(),
        "definition": f"what {PARTIAL_WORDS[chunk]} means",
        "state": "new",
        "candidates": [],
    }
    return {"blocks": [{"blockId": chunk, "concepts": [concept]}]}


def _partial_scan_routes(bodies: list[str], failure: FailedJob) -> dict[str, Any]:
    return scan_job_routes(
        bodies, PARTIAL_CLASSIFY, lambda chunk, _attempt: _chunk_output(chunk, failure)
    )


def _failed_row(
    driver: Any, browser_name: str, page_server: str, failure: FailedJob
) -> dict[str, Any] | None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    driver.get(f"{page_server}{PAGE_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    bodies: list[str] = []
    with stub_core(_partial_scan_routes(bodies, failure), bodies=bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')")
        )
        reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, PAGE_PATH)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{FAILED_ROW_SELECTOR}')")
        )
        return driver.execute_script(FAILED_ROW_SCRIPT, FAILED_ROW_SELECTOR)


def test_failed_chunk_row_shows_mapped_message_and_details(
    browser_name: str, driver: Any, page_server: str
) -> None:
    row = _failed_row(driver, browser_name, page_server, RELAY_TIMEOUT_FAILURE)
    assert row is not None, "no failed chunk row"
    assert row["number"] == EXPECTED_NUMBER, row
    assert row["reason"] == EXPECTED_REASON, row
    assert "Retry" in row["retry"], row
    assert row["summary"] == "Details", row
    assert row["details"] == EXPECTED_DETAILS, row


def test_lone_fatal_failed_part_keeps_row_with_retry(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # A lone fatal part keeps its row, so the row's Retry can retry it after credit is added.
    row = _failed_row(driver, browser_name, page_server, _reason_failure("no_credit"))
    assert row is not None, "no failed chunk row for a lone fatal part"
    assert "Retry" in row["retry"], row


def test_failed_chunk_row_with_cost_cap_shows_some_text(
    browser_name: str, driver: Any, page_server: str
) -> None:
    row = _failed_row(driver, browser_name, page_server, COST_CAP_FAILURE)
    assert row is not None, "no failed chunk row"
    assert row["reason"] is not None and row["reason"].strip(), row


# The seven provider reasons shared with the add-on; the flag is whether the reason's copy names a Settings page.
SHARED_REASONS = [
    ("no_credit", True),
    ("key_rejected", True),
    ("model_not_found", True),
    ("too_large", True),
    ("secret_blocked", False),
    ("offline", False),
    ("permission_missing", True),
]
# A whole failure: the banner names the first failed part's reason; the Open Settings button only with an action.
WHOLE_FAILURE_SCRIPT = """
const message = document.querySelector(".scan-error-message");
if (!message) return null;
return {
  message: message.textContent,
  settings: document.querySelector("button.scan-open-settings") !== null,
};
"""


def _reason_failure(reason: str) -> Any:
    return FailedJob({"error": reason, "detail": []})


def _whole_failure_banner(
    driver: Any, browser_name: str, page_server: str, reason: str
) -> dict[str, Any] | None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    driver.get(f"{page_server}{PAGE_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    bodies: list[str] = []
    every_part_fails = scan_job_routes(
        bodies, PARTIAL_CLASSIFY, lambda _chunk, _attempt: _reason_failure(reason)
    )
    with stub_core(every_part_fails, bodies=bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')")
        )
        reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, PAGE_PATH)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        wait.until(
            lambda d: d.execute_script("return !!document.querySelector('.scan-error-message')")
        )
        return driver.execute_script(WHOLE_FAILURE_SCRIPT)


@pytest.mark.parametrize(("reason", "has_settings"), SHARED_REASONS)
def test_whole_failure_shows_reason_text_and_settings_when_it_has_one(
    reason: str, has_settings: bool, browser_name: str, driver: Any, page_server: str
) -> None:
    banner = _whole_failure_banner(driver, browser_name, page_server, reason)
    assert banner is not None, f"no failure banner for {reason}"
    assert banner["message"] and banner["message"].strip(), banner
    assert banner["settings"] is has_settings, banner
