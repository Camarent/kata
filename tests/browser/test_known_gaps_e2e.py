"""End-to-end browser proof: the built extension shows real goal and course data from the stub core, not blanks.

Each case drives the real built extension through signed_in_panel (the stub core serves the routes, the
panel loads them). Each wait is on an element only that screen has. Runs once per browser (browser_name
param, see conftest.py); nothing here reaches beyond 127.0.0.1 (the stub core and the extension pages).
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import panel_url
from tests.browser.proto_seed import (
    COURSE_HAS_EXAM,
    COURSE_TITLE,
    COURSE_VERSION,
    TRACK_DEADLINE,
    TRACK_GOAL,
    TRACK_NAME,
    TRACK_SOURCES,
)
from tests.browser.proto_shots import signed_in_panel

TRACK_ID = 1
GOAL_ID = 2
TOO_SLOW_TEXT = "Too slow for the deadline."
SOURCE_ADDED = "2026-02-03"
STUB_TRACKS = {
    "items": [
        {
            "id": TRACK_ID,
            "name": TRACK_NAME,
            "deadline": TRACK_DEADLINE,
            "priority": 0,
            "status": "active",
            "items": [],
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        }
    ],
    "next_before_id": None,
}
# Pace slow: the Too slow banner shows. 0.2 concepts per day is 1.4 per week.
STUB_GOAL = {
    "id": GOAL_ID,
    "track_id": TRACK_ID,
    "name": TRACK_GOAL,
    "deadline": TRACK_DEADLINE,
    "created_at": "2026-01-01T00:00:00Z",
    "known": 2,
    "total": 5,
    "progress": 0.4,
    "velocity_per_day": 0.2,
    "pace": "slow",
    "projected_finish": None,
}
STUB_SOURCES = [
    {
        "id": 1,
        "goal_id": GOAL_ID,
        "kind": "text",
        "label": TRACK_SOURCES[0],
        "body": "",
        "added_at": f"{SOURCE_ADDED}T10:00:00Z",
    }
]
COURSE_ID = 4
# Mastery 1.0 is known and 0.5 is a half bar: the bar width of each concept row follows its mastery.
PREVIEW = {
    "carried": [
        {"id": 11, "label": "TCP", "state": "known", "mastery": 1.0},
        {"id": 12, "label": "SYN", "state": "learning", "mastery": 0.5},
    ],
    "added": [],
    "dropped": [],
}
SETTINGS_PAGE_CLASSES = frozenset(
    {
        "open-connection",
        "open-sites",
        "open-jokes",
        "open-appearance",
        "open-allowlist",
        "open-ignored",
        "open-models",
        "open-cloudKey",
        "open-transcripts",
        "open-usage",
    }
)


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _text(driver: Any, selector: str) -> str:
    return driver.execute_script(f"return document.querySelector('{selector}').textContent")


def _present(driver: Any, selector: str) -> bool:
    return driver.execute_script(f"return !!document.querySelector('{selector}')")


def _waiter(wait: Any, driver: Any, selector: str) -> None:
    wait.until(lambda _: _present(driver, selector))


def test_tracks_show_goal_data(browser_name: str, driver: Any) -> None:
    routes: dict[str, Any] = {
        "/v1/tracks": STUB_TRACKS,
        # The panel reads the first goal of every track in one batch request.
        "/v1/tracks/goals": {"goals": {str(TRACK_ID): [STUB_GOAL]}},
        f"/v1/tracks/{TRACK_ID}/goals/{GOAL_ID}/sources": STUB_SOURCES,
    }
    with signed_in_panel(driver, browser_name, "light", routes) as (_, wait, received):
        driver.get(panel_url(browser_name))
        _waiter(wait, driver, "nav.tabs")
        _click(driver, "nav.tabs wa-tab.tab-tracks")
        _waiter(wait, driver, "section.tracks-tab button.open-track")
        _click(driver, "section.tracks-tab button.open-track")
        _waiter(wait, driver, "section.track-detail p.too-slow")

        assert _text(driver, "section.track-detail h3.name") == TRACK_NAME
        assert TRACK_GOAL in _text(driver, "section.track-detail p.goal")
        assert "40%" in _text(driver, "section.track-detail p.progress")
        assert "1.4 / week" in _text(driver, "section.track-detail p.velocity")
        assert _text(driver, "section.track-detail p.too-slow") == TOO_SLOW_TEXT
        _waiter(wait, driver, "section.track-detail .sources li")
        source_row = _text(driver, "section.track-detail .sources li")
        assert TRACK_SOURCES[0] in source_row
        assert SOURCE_ADDED in source_row
    assert "GET /v1/tracks/goals" in received
    assert f"GET /v1/tracks/{TRACK_ID}/goals/{GOAL_ID}/sources" in received


def test_course_preview(browser_name: str, driver: Any) -> None:
    routes: dict[str, Any] = {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        f"/v1/courses/{COURSE_ID}/regenerate-preview": PREVIEW,
    }
    with signed_in_panel(driver, browser_name, "light", routes) as (base_url, wait, received):
        # Start exam opens the course's open_url in a new tab, then the course page shows in the panel.
        course_url = f"{base_url}/c/{COURSE_ID}"
        routes["/v1/courses"] = {
            "items": [
                {
                    "id": COURSE_ID,
                    "title": COURSE_TITLE,
                    "status": "ready",
                    "version": COURSE_VERSION,
                    "concept_ids": [],
                    "open_url": course_url,
                    "has_exam": COURSE_HAS_EXAM,
                }
            ],
            "limit": 5,
            "total": 1,
        }
        driver.get(panel_url(browser_name))
        _waiter(wait, driver, "nav.tabs")
        _click(driver, "nav.tabs wa-tab.tab-courses")
        _waiter(wait, driver, "section.courses-tab li button")
        panel_window = driver.current_window_handle

        _click(driver, "section.courses-tab li button")
        _waiter(wait, driver, "section.course-detail li.course-concept")
        assert _text(driver, "section.course-detail h3") == COURSE_TITLE
        assert _present(driver, "section.course-detail li.course-concept wa-badge.sg.known")
        widths = driver.execute_script(
            "return [...document.querySelectorAll('section.course-detail li.course-concept i')]"
            ".map((bar) => bar.style.width)"
        )
        assert widths == ["100%", "50%"]
        assert driver.execute_script(
            "return document.querySelector('section.course-detail select.start-select').disabled"
        )

        opened_before = set(driver.window_handles)
        driver.execute_script(
            "[...document.querySelectorAll('section.course-detail button')]"
            ".find((button) => button.textContent.trim() === 'Start exam').click()"
        )
        _waiter(wait, driver, "section.course-page")
        opened_tabs = set(driver.window_handles) - opened_before
        assert len(opened_tabs) == 1
        for handle in opened_tabs:
            driver.switch_to.window(handle)
            wait.until(lambda d: d.current_url == course_url)
            driver.close()
        driver.switch_to.window(panel_window)
        assert _text(driver, "section.course-page h2") == COURSE_TITLE
    assert f"GET /v1/courses/{COURSE_ID}/regenerate-preview" in received


def test_settings_home(browser_name: str, driver: Any) -> None:
    with signed_in_panel(driver, browser_name, "light", {}) as (_, wait, _):
        driver.get(panel_url(browser_name))
        _waiter(wait, driver, "nav.tabs")
        _waiter(wait, driver, ".panel-head wa-button.open-settings")
        _click(driver, ".panel-head wa-button.open-settings")
        _waiter(wait, driver, "section.settings-home li.settings-row")
        classes: list[str] = driver.execute_script(
            "return [...document.querySelectorAll('section.settings-home li.settings-row wa-button')]"
            ".map((button) => button.className)"
        )
        page_classes = {name for css in classes for name in css.split() if name.startswith("open-")}
        assert page_classes == SETTINGS_PAGE_CLASSES
