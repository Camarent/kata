"""Browser proof: the Scan page button draws the page's graph view, and a claim point reads "According to".

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core, the lesson page and the panel).

The background scans the active tab of the window that holds the panel. So the lesson page is made
the active tab first (chrome.tabs.update from the panel), then the panel's Scan page button is clicked.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import (
    GRAPH_CLAIM_ANSWER,
    GRAPH_CLAIM_SOURCE,
    claim_page,
    graph_routes,
    stub_core,
)
from browser.waits import wait_text, wait_until

LESSON_PATH = "/lesson.html"
SCAN_LABEL = "pan"
# The concept id the stub's graph routes answer; the panel reads /v1/graph/concepts/<id> for it.
GRAPH_STUB_CONCEPT_ID = 0
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
GRAPH_POINT_QUESTION_SELECTOR = "section.scan-results li.graph-point span.graph-q"
GRAPH_POINT_ANSWER_SELECTOR = "section.scan-results li.graph-point span.graph-a"
# The core answers the chunk index as the block id; the cached classification names the topic, and each
# finished extract job carries the chunk's blocks (chunk 0 here). The graph view comes from graph_routes.
STUB_CONCEPT = {
    "word": "pan",
    "conceptId": 7,
    "label": SCAN_LABEL,
    "definition": "a cooking pan",
    "state": "new",
    "candidates": [],
}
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


def _run_scan_to_graph(
    driver: Any, browser_name: str, page_server: str, claim_source: str | None
) -> None:
    """Runs one scan from the lesson tab against a stub whose graph page has one point; returns once the point's answer shows."""
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    routes = {
        **STUB_ROUTES,
        **graph_routes([], claim_page(claim_source), GRAPH_STUB_CONCEPT_ID, {}),
    }
    with stub_core(routes) as base_url:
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
        wait_text(driver, GRAPH_POINT_ANSWER_SELECTOR, GRAPH_CLAIM_ANSWER)


def _scan_graph_answer(
    driver: Any, browser_name: str, page_server: str, claim_source: str | None
) -> str:
    """Runs one scan and returns the point's answer text."""
    _run_scan_to_graph(driver, browser_name, page_server, claim_source)
    return str(driver.find_element("css selector", GRAPH_POINT_ANSWER_SELECTOR).text)


def test_claim_point_reads_according_to_its_source(
    browser_name: str, driver: Any, page_server: str
) -> None:
    text = _scan_graph_answer(driver, browser_name, page_server, GRAPH_CLAIM_SOURCE)
    assert text == f"According to {GRAPH_CLAIM_SOURCE}: {GRAPH_CLAIM_ANSWER}", text


def test_plain_point_reads_as_its_answer(browser_name: str, driver: Any, page_server: str) -> None:
    text = _scan_graph_answer(driver, browser_name, page_server, None)
    assert text == GRAPH_CLAIM_ANSWER, text


def test_point_answer_sits_below_its_question(
    browser_name: str, driver: Any, page_server: str
) -> None:
    _run_scan_to_graph(driver, browser_name, page_server, GRAPH_CLAIM_SOURCE)
    # Each element's bounding box: the answer's top must be at or below the question's bottom.
    question_bottom, answer_top = driver.execute_script(
        "const q = document.querySelector(arguments[0]).getBoundingClientRect();"
        "const a = document.querySelector(arguments[1]).getBoundingClientRect();"
        "return [q.bottom, a.top];",
        GRAPH_POINT_QUESTION_SELECTOR,
        GRAPH_POINT_ANSWER_SELECTOR,
    )
    assert answer_top >= question_bottom, (question_bottom, answer_top)
