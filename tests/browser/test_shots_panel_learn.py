"""Screenshots of the learn screens of the side panel: courses, course detail, tracks, track detail, exam.

Each case is one screen in one colour scheme and browser. Every size in shot_screens.json is shot in turn.
Set KATA_BROWSER_SHOTS_DIR to write the PNGs (see browser/shots.py); unset, the cases only drive the panel.
Screen list, sizes and schemes come from shot_screens.json; the stub routes are the ones the panel tests use.
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, force_scheme, open_panel, panel_url
from browser.shots import SHOTS_DIR_ENV, shoot
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

PLAN = json.loads(
    (Path(__file__).resolve().parent / "shot_screens.json").read_text(encoding="utf-8")
)
SIZES = [(int(width), int(height)) for width, height in PLAN["sizes"]]
SCHEMES = PLAN["schemes"]

COURSE_ID = 4
STUB_LIST = {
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
STUB_RESULT = {
    "id": 7,
    "origin": "page",
    "taken_at": "2026-01-01T00:00:00Z",
    "passed": True,
    "score": 0.85,
    "status": "pending",
    "concepts": [],
}
FILL_ENTRY = """
const entry = document.querySelector('section.exam-entry');
entry.querySelector('input[name="date"]').value = '2026-01-01';
entry.querySelector('input[name="score"]').value = '85';
entry.querySelector('button.save-result').click();
"""


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _wait_present(wait: Any, selector: str) -> None:
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{selector}')"))


def _open_courses(driver: Any, wait: Any) -> None:
    _click(driver, "nav.tabs button.tab-courses")
    _wait_present(wait, "section.courses-tab li button")


def _open_course_detail(driver: Any, wait: Any) -> None:
    _open_courses(driver, wait)
    _click(driver, "section.courses-tab li button")
    _wait_present(wait, "section.course-page")


def _open_tracks(driver: Any, wait: Any) -> None:
    _click(driver, "nav.tabs button.tab-tracks")
    _wait_present(wait, "section.tracks-tab button.open-track")


def _open_track_detail(driver: Any, wait: Any) -> None:
    _open_tracks(driver, wait)
    _click(driver, "section.tracks-tab button.open-track")
    _wait_present(wait, "section.track-detail button.add-source")


def _open_exam(driver: Any, wait: Any) -> None:
    _click(driver, "nav.tabs button.tab-settings")
    _wait_present(wait, "button.open-exam-entry")
    _click(driver, "button.open-exam-entry")
    _wait_present(wait, "section.exam-entry")
    driver.execute_script(FILL_ENTRY)
    _wait_present(wait, "section.exam-result")


_NAVIGATE: dict[str, Callable[[Any, Any], None]] = {
    "courses": _open_courses,
    "course-detail": _open_course_detail,
    "tracks": _open_tracks,
    "track-detail": _open_track_detail,
    "exam": _open_exam,
}
_MISSING_SCREENS = sorted(set(_NAVIGATE) - set(PLAN["screens"]))
# A learn screen dropped from shot_screens.json must fail here, not vanish from the run (shots-report expects it too).
assert not _MISSING_SCREENS, f"shot_screens.json lacks learn screens: {', '.join(_MISSING_SCREENS)}"
SCREENS = [screen for screen in PLAN["screens"] if screen in _NAVIGATE]


def _close_new_windows(driver: Any, panel_window: str, opened_before: set[str]) -> None:
    """Close the tabs a screen opened (Open course opens the course's open_url) and return to the panel."""
    for handle in set(driver.window_handles) - opened_before:
        driver.switch_to.window(handle)
        driver.close()
    driver.switch_to.window(panel_window)


@pytest.mark.parametrize("color_scheme", SCHEMES, indirect=True)
@pytest.mark.parametrize("screen", SCREENS)
def test_panel_learn_shots(browser_name: str, color_scheme: str, screen: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    force_scheme(driver, browser_name, color_scheme)
    open_panel(driver, browser_name)
    received: list[str] = []
    routes: dict[str, Any] = {"/v1/tracks": STUB_TRACKS, "/exams/import": STUB_RESULT}
    with stub_core(routes, received) as base_url:
        # The stub serves the same dict it was started with, so the course open_url can name the stub port now.
        course_url = f"{base_url}/c/{COURSE_ID}"
        routes["/v1/courses"] = {
            **STUB_LIST,
            "items": [{**STUB_LIST["items"][0], "open_url": course_url}],
        }
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        for width, height in SIZES:
            driver.set_window_size(width, height)
            driver.get(panel_url(browser_name))
            _wait_present(wait, "nav.tabs")
            panel_window = driver.current_window_handle
            opened_before = set(driver.window_handles)
            _NAVIGATE[screen](driver, wait)
            shot = shoot(driver, f"{screen}-{color_scheme}", browser_name, width)
            # With the shots dir set, the PNG must exist; unset, shoot writes nothing and returns None.
            shots_expected = bool(os.environ.get(SHOTS_DIR_ENV))
            assert (shot is not None and shot.is_file()) == shots_expected
            _close_new_windows(driver, panel_window, opened_before)
