"""Browser proof of the courses-tracks fixes: a course's title and version stack on their own lines, a track's name and progress stack
on their own lines, and an unset track fact shows the "not set" placeholder.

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
STUB_COURSES = {
    "items": [
        {"id": COURSE_ID, "title": "Algebra", "status": "ready", "version": 2, "concept_ids": []}
    ],
    "limit": 5,
    "total": 1,
}
TRACK_ID = 1
STUB_TRACKS = {
    "items": [
        {
            "id": TRACK_ID,
            "name": "Alpha",
            "deadline": "2027-01-01",
            "priority": 0,
            "status": "active",
            "items": [],
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        }
    ],
    "next_before_id": None,
}
NOT_SET = "Not set yet."


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _text(driver: Any, selector: str) -> str:
    return driver.execute_script(f"return document.querySelector('{selector}').textContent")


def _box_edges(driver: Any, first: str, second: str) -> tuple[float, float, float, float]:
    """Bottom edge and height of the first selector's box, top edge and height of the second's, in CSS pixels.

    Heights let a caller reject a zero-size box: an element that is not rendered has zero edges and passes ">=" checks.
    """
    return driver.execute_script(
        "const a = document.querySelector(arguments[0]).getBoundingClientRect();"
        "const b = document.querySelector(arguments[1]).getBoundingClientRect();"
        "return [a.bottom, b.top, a.height, b.height];",
        first,
        second,
    )


def _margin_bottom(driver: Any, selector: str) -> float:
    """Computed bottom margin of the selector's element, in CSS pixels."""
    return driver.execute_script(
        "return parseFloat(getComputedStyle(document.querySelector(arguments[0])).marginBottom);",
        selector,
    )


def test_panel_course_title_and_version_stack(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    received: list[str] = []
    routes: dict[str, Any] = {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        "/v1/courses": STUB_COURSES,
    }
    with stub_core(routes, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)

        def present(selector: str) -> Any:
            return lambda d: d.execute_script(f"return !!document.querySelector('{selector}')")

        wait.until(present("nav.tabs"))
        _click(driver, "nav.tabs wa-tab.tab-courses")
        wait.until(present("section.courses-tab span.course-version"))
        assert (
            _text(driver, "section.courses-tab li wa-card > span:not(.course-version)") == "Algebra"
        )
        # One measurable fact: the version label starts below the title's box, not on its line.
        title_bottom, version_top, title_height, version_height = _box_edges(
            driver,
            "section.courses-tab li wa-card > span:not(.course-version)",
            "section.courses-tab span.course-version",
        )
        assert title_height > 0 and version_height > 0
        assert version_top >= title_bottom
        # The Open button starts below the version label: the card's margin rule spaces the action row.
        version_bottom, button_top, _, button_height = _box_edges(
            driver,
            "section.courses-tab span.course-version",
            "section.courses-tab li wa-card.course-card > button.btn",
        )
        assert button_height > 0
        assert button_top >= version_bottom
        # The button sits lower than the label's margin alone puts it: the button's own top margin adds space.
        assert button_top - version_bottom > _margin_bottom(
            driver, "section.courses-tab span.course-version"
        )
    assert "GET /v1/courses" in received


def test_panel_track_name_and_progress_stack(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    received: list[str] = []
    routes: dict[str, Any] = {"/v1/tracks": STUB_TRACKS}
    with stub_core(routes, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)

        def present(selector: str) -> Any:
            return lambda d: d.execute_script(f"return !!document.querySelector('{selector}')")

        wait.until(present("nav.tabs"))
        _click(driver, "nav.tabs wa-tab.tab-tracks")
        wait.until(present("section.tracks-tab li.track-row span.progress"))
        assert _text(driver, "section.tracks-tab li.track-row span.name") == "Alpha"
        # One measurable fact: the progress text starts below the name's box, not on its line.
        name_bottom, progress_top, name_height, progress_height = _box_edges(
            driver,
            "section.tracks-tab li.track-row span.name",
            "section.tracks-tab li.track-row span.progress",
        )
        assert name_height > 0 and progress_height > 0
        assert progress_top >= name_bottom
        # The Open button starts below the progress text: the row's margin rule spaces the button.
        progress_bottom, button_top, _, button_height = _box_edges(
            driver,
            "section.tracks-tab li.track-row span.progress",
            "section.tracks-tab li.track-row button.open-track",
        )
        assert button_height > 0
        assert button_top >= progress_bottom
        # The button sits lower than the progress margin alone puts it: the button's own top margin adds space.
        assert button_top - progress_bottom > _margin_bottom(
            driver, "section.tracks-tab li.track-row span.progress"
        )
    assert "GET /v1/tracks" in received


def test_panel_track_detail_unset_facts_show_placeholder(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    received: list[str] = []
    routes: dict[str, Any] = {"/v1/tracks": STUB_TRACKS}
    with stub_core(routes, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)

        def present(selector: str) -> Any:
            return lambda d: d.execute_script(f"return !!document.querySelector('{selector}')")

        wait.until(present("nav.tabs"))
        _click(driver, "nav.tabs wa-tab.tab-tracks")
        wait.until(present("section.tracks-tab button.open-track"))
        _click(driver, "section.tracks-tab button.open-track")
        wait.until(present("section.track-detail p.velocity"))
        # One measurable fact per field: an unset goal, progress or velocity shows the placeholder after its label.
        assert _text(driver, "section.track-detail p.goal") == f"Goal: {NOT_SET}"
        assert _text(driver, "section.track-detail p.progress") == f"Progress: {NOT_SET}"
        assert _text(driver, "section.track-detail p.velocity") == f"Velocity: {NOT_SET}"
    assert "GET /v1/tracks" in received
