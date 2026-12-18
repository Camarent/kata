"""Browser proof: the Courses tab shows a course's version label, Open course shows the course page with its version label.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core and the extension pages).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

COURSE_ID = 4
STUB_LIST = {
    "items": [
        {"id": COURSE_ID, "title": "Algebra", "status": "ready", "version": 2, "concept_ids": []}
    ],
    "limit": 5,
    "total": 1,
}
PREVIEW = {
    "carried": [{"id": 11, "label": "Vectors", "state": "known", "mastery": 1.0}],
    "added": [],
    "dropped": [],
}


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _text(driver: Any, selector: str) -> str:
    return driver.execute_script(f"return document.querySelector('{selector}').textContent")


@pytest.mark.core
def test_panel_course_page_with_version(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    received: list[str] = []
    # The panel probes the server on open; an unanswered probe disables Open course.
    routes: dict[str, Any] = {"/v1/health/deep": {"status": "ok", "checks": {}}}
    with stub_core(routes, received) as base_url:
        # The stub serves the same dict it was started with, so the course open_url can name the stub port now.
        course_url = f"{base_url}/c/{COURSE_ID}"
        routes["/v1/courses"] = {
            **STUB_LIST,
            "items": [{**STUB_LIST["items"][0], "open_url": course_url}],
        }
        # The concepts of the course page come from the regenerate preview: carried and dropped concepts.
        routes[f"/v1/courses/{COURSE_ID}/regenerate-preview"] = PREVIEW
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)

        def present(selector: str) -> Any:
            return lambda d: d.execute_script(f"return !!document.querySelector('{selector}')")

        wait.until(present("nav.tabs"))
        _click(driver, "nav.tabs wa-tab.tab-courses")
        wait.until(present("section.courses-tab li button"))
        assert _text(driver, "section.courses-tab span.course-version") == "Version 2"

        panel_window = driver.current_window_handle
        opened_before = set(driver.window_handles)
        _click(driver, "section.courses-tab li button")
        # Open course shows the course preview; its Open course page button opens the course page.
        wait.until(present("section.course-detail li.course-concept"))
        assert _text(driver, "section.course-detail p.course-version") == "Version 2"
        _click(driver, "section.course-detail .course-actions button.primary")
        wait.until(present("section.course-page"))
        assert _text(driver, "section.course-page h2") == "Algebra"
        assert _text(driver, "section.course-page p.course-version") == "Version 2"
        wait.until(present("section.course-page li.course-concept"))
        assert _text(driver, "section.course-page li.course-concept span.label") == "Vectors"
        assert _text(driver, "section.course-page p.course-progress") == "1 of 1 known"
        # Open course also opens the course's open_url in a new tab; check that tab, close it and return to the panel.
        opened_tabs = set(driver.window_handles) - opened_before
        assert len(opened_tabs) == 1
        for handle in opened_tabs:
            driver.switch_to.window(handle)
            wait.until(lambda d: d.current_url == course_url)
            driver.close()
        driver.switch_to.window(panel_window)
    assert "GET /v1/courses" in received
