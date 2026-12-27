"""Floating card: Summary after a scan shows the summary, Summary before any scan says to scan first.

The built content.js runs on the lesson page with the floating card, against the stub core
(stub_core.py). The collapsed pin icon opens the main card (`.card-main`); its Scan button runs a scan
whose job is done with one new concept, then the scan card's Back (`.card-scan .back`) returns to the
main card. Summary (`.card-main .summary`) posts the page text to `/summary`; the card shows the
summary text (`.card-summary`), or the scan-first text (`.card-summary .needs-scan`) before any scan.
Runs at a phone width (390 px) and a desktop width (1280 px) in Chrome and Firefox (browser_name, see
conftest.py); nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import deep_click, deep_exists, deep_find, deep_find_all, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import StatusReply, stub_core

SAMPLE_PATH = "/lesson.html"
SUMMARY_PATH = "/summary"
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
CARD_SELECTOR = ".card-main"
SCAN_BUTTON_SELECTOR = ".card-main .scan"
SUMMARY_BUTTON_SELECTOR = ".card-main .summary"
SCAN_DONE_SELECTOR = ".card-scan .status.done"
SCAN_BACK_SELECTOR = ".card-scan .back"
SUMMARY_CARD_SELECTOR = ".card-summary"
NEEDS_SCAN_SELECTOR = ".card-summary .needs-scan"
PAGE_SUMMARY = "The lesson explains katas."
CONCEPT_ID = 7
# The core answers the chunk index as the block id; the lesson page's one paragraph is chunk 0.
BLOCK_IDS = [0]
WAIT_SECONDS = 10
VIEWPORTS = {"phone": (390, 844), "desktop": (1280, 800)}
SCAN_NEEDS_TEXT = "Scan the page first."
EXISTS_SCRIPT = "return !!document.querySelector(arguments[0])"
SUMMARY_PAGE_TEXT_SELECTOR = ".card-summary .page-text"
SUMMARY_ERROR_SELECTOR = ".card-summary .error"
SUMMARY_JOB_ID = 2
# The too_large copy of the failure messages: the three sentences the card shows for a 413 reply.
TOO_LARGE_TEXT = (
    "The text is too large for one request. The model or the server accepts less text at once. "
    "Select a shorter part, or choose another model in Settings."
)


def _stub_routes() -> dict[str, Any]:
    concept = {
        "word": "Lesson",
        "conceptId": CONCEPT_ID,
        "label": "Lesson",
        "definition": "a teaching unit",
        "state": "new",
        "candidates": [],
    }
    blocks = [{"blockId": block_id, "concepts": [concept]} for block_id in BLOCK_IDS]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
    # The unprefixed paths and the snake_case JSON match the core routes (see test_float_overlay_fixes.py).
    return {
        "/scan/classification": {
            "area_id": 2,
            "topic_id": 3,
            "area": "net",
            "topic": "tcp",
            "candidates": [],
        },
        "/jobs": {"id": 1},
        "/jobs/1": {**done, "output": {"blocks": blocks}},
        "/summary": {"summary": PAGE_SUMMARY},
    }


@pytest.mark.browser
@pytest.mark.parametrize("viewport", list(VIEWPORTS.values()), ids=list(VIEWPORTS))
def test_summary_after_scan_shows_summary_not_scan_first(
    browser_name: str, driver: Any, page_server: str, viewport: tuple[int, int]
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(*viewport)
    # The extension APIs exist only on an extension page: open the panel first, then seed the session.
    open_panel(driver, browser_name)
    with stub_core(_stub_routes()) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: _open_card(d))
        wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
        # Back is shown while the scan runs too: wait for the done status, so the scan result is in before Summary.
        wait.until(lambda d: deep_exists(d, SCAN_DONE_SELECTOR))
        wait.until(lambda d: deep_click(d, SCAN_BACK_SELECTOR))
        wait.until(lambda d: deep_click(d, SUMMARY_BUTTON_SELECTOR))
        wait.until(lambda d: deep_exists(d, SUMMARY_CARD_SELECTOR))
        wait.until(lambda d: _card_text_has(d, SUMMARY_CARD_SELECTOR, PAGE_SUMMARY))
        assert deep_exists(driver, NEEDS_SCAN_SELECTOR) is False


@pytest.mark.browser
@pytest.mark.parametrize("viewport", list(VIEWPORTS.values()), ids=list(VIEWPORTS))
def test_summary_before_scan_says_scan_first(
    browser_name: str, driver: Any, page_server: str, viewport: tuple[int, int]
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(*viewport)
    open_panel(driver, browser_name)
    # No stored scan: the core answers the classification route 404, as it does for an unscanned page.
    routes = _stub_routes()
    del routes["/scan/classification"]
    received: list[str] = []
    with stub_core(routes, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: _open_card(d))
        wait.until(lambda d: deep_click(d, SUMMARY_BUTTON_SELECTOR))
        wait.until(lambda d: deep_exists(d, NEEDS_SCAN_SELECTOR))
        assert _card_text_has(driver, NEEDS_SCAN_SELECTOR, SCAN_NEEDS_TEXT)
        assert not [request for request in received if request.endswith(SUMMARY_PATH)]


@pytest.mark.browser
@pytest.mark.parametrize("viewport", list(VIEWPORTS.values()), ids=list(VIEWPORTS))
def test_queued_summary_job_shows_the_summary_when_done(
    browser_name: str, driver: Any, page_server: str, viewport: tuple[int, int]
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(*viewport)
    open_panel(driver, browser_name)
    # The first POST /summary queues job 2; the core answers the job done, and the second ask returns the summary.
    summary_calls: list[int] = []

    def summary() -> Any:
        summary_calls.append(1)
        if len(summary_calls) == 1:
            return StatusReply(202, {"id": SUMMARY_JOB_ID})
        return {"status": "done", "summary": PAGE_SUMMARY}

    routes = _stub_routes()
    routes["/summary"] = summary
    routes[f"/jobs/{SUMMARY_JOB_ID}"] = {"status": "done", "known": False, "output": {}, "topic": None}
    with stub_core(routes) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: _open_card(d))
        wait.until(lambda d: deep_click(d, SUMMARY_BUTTON_SELECTOR))
        wait.until(lambda d: _card_text_has(d, SUMMARY_PAGE_TEXT_SELECTOR, PAGE_SUMMARY))
        assert deep_exists(driver, SUMMARY_ERROR_SELECTOR) is False


@pytest.mark.browser
@pytest.mark.parametrize("viewport", list(VIEWPORTS.values()), ids=list(VIEWPORTS))
def test_too_large_summary_shows_its_failure_text(
    browser_name: str, driver: Any, page_server: str, viewport: tuple[int, int]
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(*viewport)
    open_panel(driver, browser_name)
    routes = _stub_routes()
    routes["/summary"] = StatusReply(413, {"detail": {"code": "too_large"}})
    with stub_core(routes) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: _open_card(d))
        wait.until(lambda d: deep_click(d, SUMMARY_BUTTON_SELECTOR))
        wait.until(lambda d: _card_text_has(d, SUMMARY_ERROR_SELECTOR, TOO_LARGE_TEXT))
        assert _card_text_has(driver, SUMMARY_ERROR_SELECTOR, TOO_LARGE_TEXT)
        assert deep_exists(driver, SUMMARY_PAGE_TEXT_SELECTOR) is False


def _card_text_has(driver: Any, css: str, text: str) -> bool:
    """True once the element matching css (in the card's shadow root) holds text."""
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.common.exceptions import StaleElementReferenceException

    element = deep_find(driver, css)
    if element is None:
        return False
    try:
        return text in (element.get_attribute("textContent") or "")
    except StaleElementReferenceException:
        # The card re-rendered between the find and the read: the next poll reads it again.
        return False


def _open_card(driver: Any) -> bool:
    """Click the collapsed pin icon (not the expanded mascot in .pinwrap); True once the main card shows."""
    for button in deep_find_all(driver, PIN_BUTTON_SELECTOR):
        if driver.execute_script("return !arguments[0].closest('.pinwrap')", button):
            driver.execute_script("arguments[0].click()", button)
            break
    return deep_exists(driver, CARD_SELECTOR)
