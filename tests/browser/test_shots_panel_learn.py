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
from browser.stub_core import NO_CONTENT, HeldReply, StatusReply
from tests.browser.proto_seed import (
    CONCEPT_BY_ID,
    COURSE_TITLE,
    COURSE_VERSION,
    IGNORED_CONCEPT_LABEL,
    TRACK_DEADLINE,
    TRACK_NAME,
)
from tests.browser.proto_shots import (
    RECT_IN_WINDOW_SCRIPT,
    assert_selector_inside_window,
    shoot_widths,
    signed_in_panel,
)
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
LIST_ROUTES = {
    "/v1/lists": STUB_LISTS,
    f"/v1/lists/{LIST_ID}/items": STUB_LIST_ITEMS,
    # The Library tab's load starts with GET /concepts/marks; a 404 there fails the whole review load.
    "/concepts/marks": [],
    "/v1/review/concepts": [],
}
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

CLOUD_SCREENS = frozenset(
    {"settings-cloud-setups", "settings-cloud-setup-edit", "settings-cloud-test", "scan-answered-by"}
)
CLOUD_KEY = "sk-ant-api03-browser-test"
# A setup name of 40 characters (extension/src/cloudSetups.ts MAX_SETUP_NAME_CHARS) and a long address: the wrap check.
LONG_SETUP_NAME = "Anthropic team account, billing copy 001"
assert len(LONG_SETUP_NAME) == 40, LONG_SETUP_NAME
# The provider paths the stub answers; each setup's base URL is the stub address plus one of them.
TEAM_PATH = "/providers/team-billing-gateway-region-eu-west"
BACKUP_PATH = "/providers/backup"
FORMAT_PATH = "/providers/format-check"
MESSAGES_SUFFIX = "/v1/messages"
CLOUD_MODEL = "claude-haiku-5-5"
CLOUD_SETUPS_KEY = "cloudSetups"
# Stored answers of the quick and strong levels: the first try failed on a rejected key, the next one answered.
ANSWERED_QUICK = {
    "kind": "answered",
    "setupName": LONG_SETUP_NAME,
    "model": CLOUD_MODEL,
    "at": 1767225600000,
    "because": {"setupName": "Backup", "reason": "key_rejected"},
}
ANSWERED_STRONG = {
    "kind": "failed",
    "tries": [{"setupName": "Backup", "model": CLOUD_MODEL, "reason": "key_rejected"}],
    "at": 1767225600000,
}
CLOUD_TEXT = {"id": "msg_stub", "type": "message", "role": "assistant", "model": CLOUD_MODEL}
CLOUD_PROVIDER_ROUTES: dict[str, Any] = {
    f"{TEAM_PATH}/ok{MESSAGES_SUFFIX}": {
        **CLOUD_TEXT,
        "content": [{"type": "text", "text": "OK"}],
        "stop_reason": "end_turn",
        "usage": {"input_tokens": 1, "output_tokens": 1},
    },
    f"{BACKUP_PATH}/bad{MESSAGES_SUFFIX}": StatusReply(
        401, {"type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"}}
    ),
    f"{FORMAT_PATH}/warn{MESSAGES_SUFFIX}": {
        **CLOUD_TEXT,
        "content": [],
        "stop_reason": "end_turn",
        "usage": {"input_tokens": 1, "output_tokens": 0},
    },
}
# Per screen: the selectors whose every match must lie inside the window at each size.
CLOUD_INSIDE_WINDOW: dict[str, tuple[str, ...]] = {
    "settings-cloud-setups": ("section.cloud-setups", "section.cloud-level", "p.answered-by"),
    "settings-cloud-setup-edit": ("section.cloud-setups", "form.cloud-setup-form"),
    "settings-cloud-test": ("section.cloud-setups", "section.cloud-level", "li.cloud-test-result", "p.answered-by"),
    "scan-answered-by": ("p.answered-by",),
}


def _cloud_setup(setup_id: str, name: str, base_url: str) -> dict[str, Any]:
    return {"id": setup_id, "name": name, "kind": "anthropic", "baseUrl": base_url, "apiKey": CLOUD_KEY}


def _cloud_entry(setup_id: str) -> dict[str, Any]:
    return {"setupId": setup_id, "model": CLOUD_MODEL, "limitField": "max_tokens", "readsImages": None}


def _cloud_storage(screen: str, base_url: str) -> list[tuple[str, Any]]:
    """The storage a cloud screen starts from: two setups (one in the quick list, two in the strong list).

    The test screen adds a third setup that answers with no content, and fills both lists for its test run.
    """
    if screen not in CLOUD_SCREENS:
        return []
    team = _cloud_setup("setup-team", LONG_SETUP_NAME, f"{base_url}{TEAM_PATH}/ok")
    backup = _cloud_setup("setup-backup", "Backup", f"{base_url}{BACKUP_PATH}/bad")
    setups = [team, backup]
    quick = [team["id"]]
    strong = [team["id"], backup["id"]]
    if screen == "settings-cloud-test":
        format_setup = _cloud_setup("setup-format", "Format check", f"{base_url}{FORMAT_PATH}/warn")
        setups.append(format_setup)
        quick = [team["id"], backup["id"]]
        strong = [format_setup["id"]]
    value = {
        "setups": setups,
        "levels": {
            "quick": [_cloud_entry(setup_id) for setup_id in quick],
            "strong": [_cloud_entry(setup_id) for setup_id in strong],
        },
    }
    return [
        (CLOUD_SETUPS_KEY, value),
        ("answeredBy.quick", ANSWERED_QUICK),
        ("answeredBy.strong", ANSWERED_STRONG),
    ]


# Sub-pixel slack at the window edges: scrollIntoView can leave an element 0.1 px above the top edge.
EDGE_SLACK_PX = 1


def _assert_each_inside(driver: Any, selector: str) -> None:
    """Assert every element matching selector lies inside the window (light DOM), each one scrolled into view first.

    The width is always checked. The height only when the element fits the window: a section taller than the
    window scrolls the panel, so its bottom edge is below the window by design.
    """
    elements = driver.execute_script("return [...document.querySelectorAll(arguments[0])]", selector)
    assert elements, f"no element matches {selector}"
    for element in elements:
        driver.execute_script("arguments[0].scrollIntoView({block: 'start'});", element)
        left, top, right, bottom, inner_width, inner_height = driver.execute_script(RECT_IN_WINDOW_SCRIPT, element)
        assert left >= -EDGE_SLACK_PX and right <= inner_width + EDGE_SLACK_PX, (
            f"a {selector} is outside the window width {inner_width}: left {left}, right {right}"
        )
        if bottom - top <= inner_height:
            assert top >= -EDGE_SLACK_PX and bottom <= inner_height + EDGE_SLACK_PX, (
                f"a {selector} is outside the window height {inner_height}: top {top}, bottom {bottom}"
            )


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _wait_present(wait: Any, selector: str) -> None:
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{selector}')"))


def _open_courses(driver: Any, wait: Any) -> None:
    _click(driver, "nav.tabs wa-tab.tab-tracks")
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
    # The cloud models page replaces the cloud key page: its section marks the page open.
    _open_settings_page(driver, wait, "cloudKey", "section.cloud-setups")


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
    _click(driver, "nav.tabs wa-tab.tab-tracks")
    _wait_present(wait, "section.courses-tab span.course-state")
    driver.execute_script(MOVE_DATE_NOW_PAST_WAIT)
    _wait_present(wait, WAIT_ENDED_SELECTOR)


def _open_track_delete(driver: Any, wait: Any) -> None:
    _open_track_detail(driver, wait)
    _wait_present(wait, ".delete-track")


def _open_list_rename(driver: Any, wait: Any) -> None:
    # The list name on the Library tab opens the list detail, which has the Rename button.
    _click(driver, "nav.tabs wa-tab.tab-review")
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


def _wait_count(wait: Any, selector: str, count: int) -> None:
    wait.until(lambda d: d.execute_script(f"return document.querySelectorAll('{selector}').length >= {count}"))


def _open_cloud_setups(driver: Any, wait: Any) -> None:
    _open_cloud_key(driver, wait)
    _wait_present(wait, "section.cloud-setups button.cloud-setup-edit")


def _open_cloud_setup_edit(driver: Any, wait: Any) -> None:
    _open_cloud_setups(driver, wait)
    _click(driver, "section.cloud-setups button.cloud-setup-edit")
    _wait_present(wait, "form.cloud-setup-form")


def _open_cloud_test(driver: Any, wait: Any) -> None:
    # The test run answers from the providers of the stub: one result per setup in the level lists.
    _open_cloud_setups(driver, wait)
    _click(driver, "section.cloud-levels button.cloud-levels-test")
    _wait_count(wait, "li.cloud-test-result", 3)


def _open_scan_answered_by(driver: Any, wait: Any) -> None:
    # The stored answers show on the Scan tab, which the panel opens on; the storage is seeded before the panel loads.
    _wait_present(wait, "p.answered-by")


_NAVIGATE: dict[str, Callable[[Any, Any], None]] = {
    "settings-cloud-setups": _open_cloud_setups,
    "settings-cloud-setup-edit": _open_cloud_setup_edit,
    "settings-cloud-test": _open_cloud_test,
    "scan-answered-by": _open_scan_answered_by,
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
        # The cloud models page reads today's add-on usage; without an answer it shows an error notice.
        "/v1/usage": {"addon": []},
        **SCREEN_ROUTES.get(screen, {}),
        **CLOUD_PROVIDER_ROUTES,
    }
    release_mark = threading.Event()
    routes[MARK_SEND_PATH] = HeldReply(release_mark, MARK_HOLD_SECONDS, NO_CONTENT)
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (base_url, wait, _received):
        # The stub serves the same dict it was started with, so the course open_url can name the stub port now.
        course_url = f"{base_url}/c/{COURSE_ID}"
        routes["/v1/courses"] = _course_list(screen, course_url)
        reply = driver.execute_async_script(SEED_SCRIPT, QUEUE_KEY, PENDING_MARKS)
        assert reply == {"ok": True}, reply
        for key, value in _cloud_storage(screen, base_url):
            reply = driver.execute_async_script(SEED_SCRIPT, key, value)
            assert reply == {"ok": True}, reply

        def prepare() -> None:
            driver.get(panel_url(browser_name))
            _wait_present(wait, "nav.tabs")
            panel_window = driver.current_window_handle
            opened_before = set(driver.window_handles)
            _NAVIGATE[screen](driver, wait)
            for inside in INSIDE_WINDOW.get(screen, ()):
                assert_selector_inside_window(driver, inside)
            for each in CLOUD_INSIDE_WINDOW.get(screen, ()):
                _assert_each_inside(driver, each)
            if screen in CLOUD_SCREENS:
                # The stored key never reaches the page text; only the masked form shows part of it.
                assert not driver.execute_script(
                    "return document.body.innerText.includes(arguments[0])", CLOUD_KEY
                ), f"raw cloud key visible on {screen}"
            # Close the tabs the screen opened (Open course) and return to the panel, so the shot and the
            # next size's viewport both act on the panel window.
            _close_new_windows(driver, panel_window, opened_before)

        try:
            shoot_widths(driver, screen, color_scheme, browser_name, prepare)
        finally:
            release_mark.set()
