"""Screenshots of the learn screens of the side panel: courses, course detail, tracks, track detail, exam.

Each case is one screen in one colour scheme and browser. Every size in shot_screens.json is shot in turn.
Set KATA_BROWSER_SHOTS_DIR to write the PNGs (see browser/shots.py); unset, the cases only drive the panel.
Screen list, sizes and schemes come from shot_screens.json; the stub routes are the ones the panel tests use.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any

import pytest

from browser.panel_page import panel_url
from browser.signed_in import SEED_SCRIPT
from browser.stub_core import NO_CONTENT, HeldReply
from tests.browser.proto_seed import (
    CONCEPT_BY_ID,
    COURSE_TITLE,
    COURSE_VERSION,
    IGNORED_CONCEPT_LABEL,
    TRACK_DEADLINE,
    TRACK_NAME,
)
from tests.browser.proto_shots import assert_selector_inside_window, shoot_widths, signed_in_panel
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
# The panel sends queued marks once the server answers its probe, and drops one answered 404. The stub
# holds the send until the test ends, so the mark stays queued. The hold outlasts every size of a case.
MARK_SEND_PATH = f"/marks/{PENDING_MARKS[0]['id']}"
MARK_HOLD_SECONDS = 120
# The courses-states screen: one course per build state besides ready (the ready row is COURSE_ID).
COURSE_STATE_ROWS = [
    {"id": 31, "title": "Queued course", "status": "queued"},
    {"id": 32, "title": "Building course", "status": "generating"},
    {"id": 33, "title": "Failed course", "status": "failed"},
]
# The courses-wait-ended screen: one course still running, so the list poll keeps waiting on it.
RUNNING_COURSE = {"id": 34, "title": "Running course", "status": "generating"}
# extension/src/config.ts COURSE_POLL_MAX_WAIT_MS: once the poll has waited this long, it ends with the course
# still in progress and the Courses tab draws the wait-ended notice (p.course-wait-ended).
COURSE_POLL_MAX_WAIT_MS = 3600000
WAIT_ENDED_SELECTOR = "p.course-wait-ended"
# Moves the page's Date.now past COURSE_POLL_MAX_WAIT_MS, so the next poll tick ends the wait without any real
# waiting. The poll captured its start time when the Courses tab opened, before this script runs.
# Firefox runs the script in a sandbox: wrappedJSObject reaches the page's own Date, and a bound Number is a
# function of the page itself, which the page may call (a sandbox function it may not; eval is blocked by CSP).
MOVE_DATE_NOW_PAST_WAIT = f"""
const page = window.wrappedJSObject || window;
page.Date.now = page.Number.bind(null, page.Date.now() + {COURSE_POLL_MAX_WAIT_MS} + 1);
"""
LIST_ID = 3
STUB_LISTS = [{"id": LIST_ID, "name": "Week 1", "item_count": 1}]
STUB_LIST_ITEMS = {
    "items": [
        {
            "concept_id": 1,
            "label": CONCEPT_BY_ID["syn"].label,
            "topic_label": CONCEPT_BY_ID["tcp"].label,
        }
    ]
}
LIST_ROUTES = {"/v1/lists": STUB_LISTS, f"/v1/lists/{LIST_ID}/items": STUB_LIST_ITEMS}
SCREEN_ROUTES: dict[str, dict[str, Any]] = {"list-rename": LIST_ROUTES}
# Per screen: the selector that must lie inside the window at every size (the element the case is about).
INSIDE_WINDOW: dict[str, tuple[str, ...]] = {
    "courses-wait-ended": (WAIT_ENDED_SELECTOR, ".course-check-again"),
    "courses-states": (".course-state",),
    "track-delete": (".delete-track",),
    "list-rename": (".rename",),
    "source-add-no-goal": ("section.source-add p.status.reason",),
    "track-create-budget-error": ("form.track-create p.error",),
}
# Typed into the paste box only so the add-source submit is not empty; the no-goal check runs before any read.
NO_GOAL_SOURCE_TEXT = f"{CONCEPT_BY_ID['seq'].label} counts the bytes sent so far in a TCP stream."
# Sets a time budget that is not a positive whole number and submits the create-track form.
BAD_BUDGET_SCRIPT = """
const form = document.querySelector('form.track-create');
form.querySelector('input[name="minutes"]').value = '0';
form.querySelector('button[type="submit"]').click();
"""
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
    # The cloud models page replaces the cloud key page in task 15; either section counts as open.
    _open_settings_page(driver, wait, "cloudKey", "section.cloud-key-settings, section.cloud-setups")


def _open_transcripts(driver: Any, wait: Any) -> None:
    # The transcripts row exists only with a session; the signed-in panel seeds one.
    _open_settings_page(driver, wait, "transcripts", "section.transcripts")


def _open_signout_confirm(driver: Any, wait: Any) -> None:
    _open_settings_page(driver, wait, "connection", "section.settings-connection")
    _click(driver, "section.settings-connection .sign-out")
    _wait_present(wait, "section.signout-confirm p.note")


def _wait_text(wait: Any, selector: str) -> None:
    wait.until(
        lambda d: d.execute_script(
            f"const el = document.querySelector('{selector}'); return !!el && el.textContent.trim() !== ''"
        )
    )


def _open_courses_states(driver: Any, wait: Any) -> None:
    _open_courses(driver, wait)
    _wait_present(wait, "section.courses-tab span.course-state")


def _open_courses_wait_ended(driver: Any, wait: Any) -> None:
    # The running course keeps the list poll waiting; with Date.now moved past COURSE_POLL_MAX_WAIT_MS the
    # next tick ends the wait and the tab draws the notice with its Check again button. The list has no
    # ready course, so no row has a button to wait for.
    _click(driver, "nav.tabs wa-tab.tab-courses")
    _wait_present(wait, "section.courses-tab span.course-state")
    driver.execute_script(MOVE_DATE_NOW_PAST_WAIT)
    _wait_present(wait, WAIT_ENDED_SELECTOR)


def _open_track_delete(driver: Any, wait: Any) -> None:
    _open_track_detail(driver, wait)
    _wait_present(wait, ".delete-track")


def _open_list_rename(driver: Any, wait: Any) -> None:
    # The list name on the Courses tab opens the list detail, which has the Rename button.
    _click(driver, "nav.tabs wa-tab.tab-courses")
    _wait_present(wait, "section.lists-section button.list-title")
    _click(driver, "section.lists-section button.list-title")
    _wait_present(wait, ".rename")


def _open_track_create_budget_error(driver: Any, wait: Any) -> None:
    _click(driver, "nav.tabs wa-tab.tab-tracks")
    _wait_present(wait, "section.tracks-tab button.new-track")
    _click(driver, "section.tracks-tab button.new-track")
    _wait_present(wait, "form.track-create")
    driver.execute_script(BAD_BUDGET_SCRIPT)
    _wait_text(wait, "form.track-create p.error")


def _open_source_add_no_goal(driver: Any, wait: Any) -> None:
    # The stub serves no track goals, so the track has no goal: submitting the add-source form says why.
    _open_track_detail(driver, wait)
    _click(driver, "section.track-detail button.add-source")
    _wait_present(wait, "section.source-add wa-button.add-source")
    _click(driver, "section.source-add wa-button.paste-text")
    _wait_present(wait, "section.source-add textarea.paste-text-input")
    driver.find_element("css selector", "section.source-add textarea.paste-text-input").send_keys(
        NO_GOAL_SOURCE_TEXT
    )
    _click(driver, "section.source-add wa-button.add-source")
    _wait_present(wait, INSIDE_WINDOW["source-add-no-goal"][0])


def _course_list(screen: str, course_url: str) -> dict[str, Any]:
    """The Courses list the screen draws: one ready course, the build states too, or one running course."""
    ready = {**STUB_LIST["items"][0], "open_url": course_url}
    if screen == "courses-wait-ended":
        return {
            **STUB_LIST,
            "items": [{**RUNNING_COURSE, "version": COURSE_VERSION, "concept_ids": []}],
        }
    if screen != "courses-states":
        return {**STUB_LIST, "items": [ready]}
    rows = [{**row, "version": COURSE_VERSION, "concept_ids": []} for row in COURSE_STATE_ROWS]
    return {**STUB_LIST, "items": [rows[0], rows[1], ready, rows[2]], "total": 4}


_NAVIGATE: dict[str, Callable[[Any, Any], None]] = {
    "courses": _open_courses,
    "courses-states": _open_courses_states,
    "courses-wait-ended": _open_courses_wait_ended,
    "course-detail": _open_course_detail,
    "tracks": _open_tracks,
    "track-detail": _open_track_detail,
    "track-delete": _open_track_delete,
    "track-create-budget-error": _open_track_create_budget_error,
    "list-rename": _open_list_rename,
    "source-add-no-goal": _open_source_add_no_goal,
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
        **SCREEN_ROUTES.get(screen, {}),
    }
    release_mark = threading.Event()
    routes[MARK_SEND_PATH] = HeldReply(release_mark, MARK_HOLD_SECONDS, NO_CONTENT)
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (base_url, wait, _received):
        # The stub serves the same dict it was started with, so the course open_url can name the stub port now.
        course_url = f"{base_url}/c/{COURSE_ID}"
        routes["/v1/courses"] = _course_list(screen, course_url)
        reply = driver.execute_async_script(SEED_SCRIPT, QUEUE_KEY, PENDING_MARKS)
        assert reply == {"ok": True}, reply

        def prepare() -> None:
            driver.get(panel_url(browser_name))
            _wait_present(wait, "nav.tabs")
            panel_window = driver.current_window_handle
            opened_before = set(driver.window_handles)
            _NAVIGATE[screen](driver, wait)
            for inside in INSIDE_WINDOW.get(screen, ()):
                assert_selector_inside_window(driver, inside)
            # Close the tabs the screen opened (Open course) and return to the panel, so the shot and the
            # next size's viewport both act on the panel window.
            _close_new_windows(driver, panel_window, opened_before)

        try:
            shoot_widths(driver, screen, color_scheme, browser_name, prepare)
        finally:
            release_mark.set()
