"""Browser proof: the Report wrong control in the panel graph view sends a study report for its concept.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core, the lesson page and the panel).

The scan runs from the lesson tab as in the scan graph test; the graph page has one concept, so the
concept row carries the Report wrong control. Clicking it posts the report to the stub core.
"""

from __future__ import annotations

import json
from typing import Any

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import STUDY_REPORTS_PATH, graph_routes, study_report_routes, stub_core
from browser.waits import wait_text, wait_until

LESSON_PATH = "/lesson.html"
SCAN_LABEL = "pan"
CONCEPT_ID = 0
CONCEPT_NAME = "pan"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
CONCEPT_ROW_SELECTOR = "section.scan-results li.graph-concept"
SHOW_BUTTON_SELECTOR = f"{CONCEPT_ROW_SELECTOR} button.graph-toggle"
MORE_SELECTOR = f"{CONCEPT_ROW_SELECTOR} details.graph-more > summary"
REPORT_BUTTON_SELECTOR = f"{CONCEPT_ROW_SELECTOR} button.report-wrong-button"
REPORT_SEND_SELECTOR = f"{CONCEPT_ROW_SELECTOR} button.report-wrong-send"
REPORT_STATUS_SELECTOR = f"{CONCEPT_ROW_SELECTOR} span.report-wrong-status"
REPORT_SENT_TEXT = "Sent"
PHONE_VIEWPORT = (390, 844)
# A concept row with the report control closed is at most two text lines high (row decision, 55 px).
ROW_MAX_HEIGHT_PX = 55
ROW_HEIGHT_SCRIPT = "return arguments[0].getBoundingClientRect().height;"
STUB_CONCEPT = {
    "word": "pan",
    "conceptId": 7,
    "label": SCAN_LABEL,
    "definition": "a cooking pan",
    "state": "new",
    "candidates": [],
}
# The scan's classify, extract and graph jobs, as the scan graph test stubs them.
STUB_ROUTES = {
    "/scan/classification": {
        "area_id": 1,
        "topic_id": 1,
        "area": "cooking",
        "topic": SCAN_LABEL,
        "candidates": [],
    },
    "/jobs": {"id": 1},
    "/jobs/1": {
        "status": "done",
        "output": {"blocks": [{"blockId": 0, "concepts": [STUB_CONCEPT]}]},
    },
}
GRAPH_PAGE = {
    "page_key": "https://example.test/lesson",
    "concepts": [{"id": CONCEPT_ID, "name": CONCEPT_NAME, "trust": "high"}],
    "contexts": [],
    "mentions": [],
    "points": [],
}
# Makes the lesson tab active (the background scans the active tab), then clicks the Scan page button.
# The last argument of execute_async_script is the callback.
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


def test_report_wrong_in_graph_view_sends_the_concept_report(
    browser_name: str, driver: Any, page_server: str
) -> None:
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    driver.set_window_size(*PHONE_VIEWPORT)
    open_panel(driver, browser_name)
    routes = {
        **STUB_ROUTES,
        **graph_routes([], GRAPH_PAGE, CONCEPT_ID, {}),
        **study_report_routes(),
    }
    received: list[str] = []
    bodies: list[str] = []
    with stub_core(routes, received=received, bodies=bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.execute_script(
                f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')"
            ),
        )
        reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, LESSON_PATH)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.execute_script(
                f"return !!document.querySelector('{SHOW_BUTTON_SELECTOR}')"
            ),
        )
        row = driver.find_element("css selector", CONCEPT_ROW_SELECTOR)
        row_height = driver.execute_script(ROW_HEIGHT_SCRIPT, row)
        assert row_height <= ROW_MAX_HEIGHT_PX, row_height
        # The report control is under More in the row's details, which open on Show.
        driver.find_element("css selector", SHOW_BUTTON_SELECTOR).click()
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.execute_script(
                f"return !!document.querySelector('{REPORT_BUTTON_SELECTOR}')"
            ),
        )
        driver.find_element("css selector", MORE_SELECTOR).click()
        driver.find_element("css selector", REPORT_BUTTON_SELECTOR).click()
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.execute_script(
                f"return !!document.querySelector('{REPORT_SEND_SELECTOR}')"
            ),
        )
        driver.find_element("css selector", REPORT_SEND_SELECTOR).click()
        wait_text(driver, REPORT_STATUS_SELECTOR, REPORT_SENT_TEXT)
    assert f"POST {STUDY_REPORTS_PATH}" in received, received
    sent = [
        json.loads(body)
        for body, path in zip(bodies, received)
        if path == f"POST {STUDY_REPORTS_PATH}"
    ]
    assert sent == [{"entity": "concept", "entity_id": CONCEPT_ID}], sent
