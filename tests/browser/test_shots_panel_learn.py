"""Screenshots of the learn screens of the side panel: courses, course detail, tracks, track detail, exam.

Each case is one screen in one colour scheme and browser. Every size in shot_screens.json is shot in turn.
Set KATA_BROWSER_SHOTS_DIR to write the PNGs (see browser/shots.py); unset, the cases only drive the panel.
Screen list, sizes and schemes come from shot_screens.json; the stub routes are the ones the panel tests use.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest

from browser.panel_page import panel_url
from browser.signed_in import SEED_SCRIPT
from tests.browser.proto_seed import (
    CONCEPT_BY_ID,
    COURSE_TITLE,
    COURSE_VERSION,
    IGNORED_CONCEPT_LABEL,
    TRACK_DEADLINE,
    TRACK_NAME,
)
from tests.browser.proto_shots import shoot_widths, signed_in_panel
from tests.browser.shots import load_shot_plan

PLAN = load_shot_plan()

COURSE_ID = 4
STUB_LIST = {
    "items": [
        {
            "id": COURSE_ID,
            "title": COURSE_TITLE,
            "status": "ready",
            "version": COURSE_VERSION,
            "concept_ids": [],
        }
    ],
    "limit": 5,
    "total": 1,
}
TRACK_ID = 1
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
STUB_RESULT = {
    "id": 7,
    "origin": "page",
    "taken_at": "2026-01-01T00:00:00Z",
    "passed": True,
    "score": 0.85,
    "status": "pending",
    "concepts": [],
}
# The course page's concepts come from the regenerate preview: carried and dropped concepts (as in test_panel_course).
COURSE_PREVIEW = {
    "carried": [{"id": 11, "label": CONCEPT_BY_ID["seq"].label, "state": "known", "mastery": 0.6}],
    "added": [],
    "dropped": [],
}
IGNORED_ROWS = [{"concept_id": 21, "label": IGNORED_CONCEPT_LABEL}]
# Storage key of the pending marks queue (extension/src/offlineQueue.ts QUEUE_KEY). One pending mark makes
# the sign-out confirm show the unsynced note.
QUEUE_KEY = "kata.markQueue"
PENDING_MARKS = [{"kind": "topic", "id": 1, "state": "known"}]
SETTINGS_BUTTON_SELECTOR = ".panel-head wa-button.open-settings"
FILL_ENTRY = """
const entry = document.querySelector('section.exam-entry');
entry.querySelector('input[name="date"]').value = '2026-01-01';
entry.querySelector('input[name="score"]').value = '85';
entry.querySelector('wa-button.save-result').click();
"""


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _wait_present(wait: Any, selector: str) -> None:
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{selector}')"))


def _open_courses(driver: Any, wait: Any) -> None:
    _click(driver, "nav.tabs wa-tab.tab-courses")
    _wait_present(wait, "section.courses-tab li button")


def _open_course_detail(driver: Any, wait: Any) -> None:
    # The course row opens the preview (course-detail); the course page is behind its Open page button.
    _open_courses(driver, wait)
    _click(driver, "section.courses-tab li button")
    _wait_present(wait, "section.course-detail")
    _wait_present(wait, "section.course-detail li.course-concept")


def _open_tracks(driver: Any, wait: Any) -> None:
    _click(driver, "nav.tabs wa-tab.tab-tracks")
    _wait_present(wait, "section.tracks-tab button.open-track")


def _open_track_detail(driver: Any, wait: Any) -> None:
    _open_tracks(driver, wait)
    _click(driver, "section.tracks-tab button.open-track")
    _wait_present(wait, "section.track-detail button.add-source")


def _open_exam(driver: Any, wait: Any) -> None:
    _open_track_detail(driver, wait)
    _wait_present(wait, "section.track-detail button.open-exam-entry")
    _click(driver, "section.track-detail button.open-exam-entry")
    _wait_present(wait, "section.exam-entry")
    driver.execute_script(FILL_ENTRY)
    _wait_present(wait, "section.exam-result")


def _open_settings_page(driver: Any, wait: Any, page: str, shown_selector: str) -> None:
    """Open the settings home from the panel header, then the settings page named by its row class (open-<page>)."""
    _click(driver, SETTINGS_BUTTON_SELECTOR)
    _wait_present(wait, "section.settings-home")
    _click(driver, f"section.settings-home wa-button.open-{page}")
    _wait_present(wait, shown_selector)


def _open_sites(driver: Any, wait: Any) -> None:
    _open_settings_page(driver, wait, "sites", "section.settings-sites")


def _open_jokes(driver: Any, wait: Any) -> None:
    _open_settings_page(driver, wait, "jokes", "section.settings-jokes")


def _open_appearance(driver: Any, wait: Any) -> None:
    _open_settings_page(driver, wait, "appearance", "section.settings-appearance")


def _open_ignored(driver: Any, wait: Any) -> None:
    _open_settings_page(driver, wait, "ignored", ".ignored-list")


def _open_cloud_key(driver: Any, wait: Any) -> None:
    # The home row class is open-<page> with the page name as typed (camelCase), so it is open-cloudKey.
    _open_settings_page(driver, wait, "cloudKey", "section.cloud-key-settings")


def _open_transcripts(driver: Any, wait: Any) -> None:
    # The transcripts row exists only with a session; the signed-in panel seeds one.
    _open_settings_page(driver, wait, "transcripts", "section.transcripts")


def _open_signout_confirm(driver: Any, wait: Any) -> None:
    _open_settings_page(driver, wait, "connection", "section.settings-connection")
    _click(driver, "section.settings-connection .sign-out")
    _wait_present(wait, "section.signout-confirm p.note")


_NAVIGATE: dict[str, Callable[[Any, Any], None]] = {
    "courses": _open_courses,
    "course-detail": _open_course_detail,
    "tracks": _open_tracks,
    "track-detail": _open_track_detail,
    "exam": _open_exam,
    "settings-sites": _open_sites,
    "settings-jokes": _open_jokes,
    "settings-appearance": _open_appearance,
    "ignored-list": _open_ignored,
    "settings-cloud-key": _open_cloud_key,
    "settings-transcripts": _open_transcripts,
    "signout-confirm": _open_signout_confirm,
}
_MISSING_SCREENS = sorted(set(_NAVIGATE) - set(PLAN.screens))
# A learn screen dropped from shot_screens.json must fail here, not vanish from the run (shots-report expects it too).
assert not _MISSING_SCREENS, f"shot_screens.json lacks learn screens: {', '.join(_MISSING_SCREENS)}"
SCREENS = [screen for screen in PLAN.screens if screen in _NAVIGATE]


def _close_new_windows(driver: Any, panel_window: str, opened_before: set[str]) -> None:
    """Close the tabs a screen opened (Open course opens the course's open_url) and return to the panel."""
    for handle in set(driver.window_handles) - opened_before:
        driver.switch_to.window(handle)
        driver.close()
    driver.switch_to.window(panel_window)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", SCREENS)
def test_panel_learn_shots(browser_name: str, color_scheme: str, screen: str, driver: Any) -> None:
    routes: dict[str, Any] = {
        "/v1/tracks": STUB_TRACKS,
        "/exams/import": STUB_RESULT,
        f"/v1/courses/{COURSE_ID}/regenerate-preview": COURSE_PREVIEW,
        # The ignored list page opens only once its rows load (sidepanelIgnored openIgnoredPage).
        "/concepts/ignored": IGNORED_ROWS,
    }
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (base_url, wait, _received):
        # The stub serves the same dict it was started with, so the course open_url can name the stub port now.
        course_url = f"{base_url}/c/{COURSE_ID}"
        routes["/v1/courses"] = {
            **STUB_LIST,
            "items": [{**STUB_LIST["items"][0], "open_url": course_url}],
        }
        reply = driver.execute_async_script(SEED_SCRIPT, QUEUE_KEY, PENDING_MARKS)
        assert reply == {"ok": True}, reply

        def prepare() -> None:
            driver.get(panel_url(browser_name))
            _wait_present(wait, "nav.tabs")
            panel_window = driver.current_window_handle
            opened_before = set(driver.window_handles)
            _NAVIGATE[screen](driver, wait)
            # Close the tabs the screen opened (Open course) and return to the panel, so the shot and the
            # next size's viewport both act on the panel window.
            _close_new_windows(driver, panel_window, opened_before)

        shoot_widths(driver, screen, color_scheme, browser_name, prepare)
