"""Screenshots of the study screens of the side panel: quiz-run, quiz-end, course-page and exam-run.

quiz-run and course-page are driven from the panel like the learn screens. quiz-end and exam-run have no route
in the built extension: they are listed in UNREACHABLE with the reason, after the caller chain was traced.
Each case is one screen in one colour scheme and browser. Every size in shot_screens.json is shot in turn.
Set KATA_BROWSER_SHOTS_DIR to write the PNGs (see browser/shots.py); unset, the cases only drive the panel.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any

import pytest

from browser.panel_page import panel_url
from browser.stub_core import NO_CONTENT
from tests.browser.proto_seed import (
    CONCEPT_BY_ID,
    COURSE_TITLE,
    COURSE_VERSION,
    TRACK_DEADLINE,
    TRACK_NAME,
)
from tests.browser.proto_shots import shoot_widths, signed_in_panel
from tests.browser.shots import load_shot_plan

PLAN = load_shot_plan()

# The four study screens of the inventory, plus quiz-run-loading (the quiz run while its questions load).
GROUP_IDS: frozenset[str] = frozenset(
    {"quiz-run", "quiz-run-loading", "quiz-end", "course-page", "exam-run"}
)

COURSE_ID = 4
STUB_COURSES = {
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
# The course page's concepts come from the regenerate preview: one carried concept (as in the learn shots).
COURSE_PREVIEW = {
    "carried": [{"id": 11, "label": CONCEPT_BY_ID["seq"].label, "state": "known", "mastery": 0.6}],
    "added": [],
    "dropped": [],
}


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _wait_present(wait: Any, selector: str) -> None:
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{selector}')"))


def _open_quiz_run(driver: Any, wait: Any) -> None:
    """Track detail Quiz button: the quiz-run screen opens (its status line shows until questions load)."""
    _click(driver, "nav.tabs wa-tab.tab-tracks")
    _wait_present(wait, "section.tracks-tab button.open-track")
    _click(driver, "section.tracks-tab button.open-track")
    _wait_present(wait, "section.track-detail button.quiz")
    _click(driver, "section.track-detail button.quiz")
    _wait_present(wait, "section.quiz-run wa-button.stop")


# The quiz run asks the core for its questions on GET /quiz/mini. The stub holds that answer on QUIZ_GATE,
# so the quiz-run-loading setup can see the loading line; the gate opens after the shots, releasing the request.
QUIZ_MINI_PATH = "/quiz/mini"
QUIZ_GATE = threading.Event()
QUIZ_GATE_TIMEOUT_SECONDS = 30
LOADING_LINE_SELECTOR = "section.quiz-run p.status"


def _gated_quiz_mini() -> Any:
    """The stub's /quiz/mini answer: hold until the test opens QUIZ_GATE, then answer 204 (no questions)."""
    QUIZ_GATE.wait(QUIZ_GATE_TIMEOUT_SECONDS)
    return NO_CONTENT


def _open_quiz_run_loading(driver: Any, wait: Any) -> None:
    """Quiz run with the question request held: the run shows its one loading status line."""
    _open_quiz_run(driver, wait)
    _wait_present(wait, LOADING_LINE_SELECTOR)


def _open_course_page(driver: Any, wait: Any) -> None:
    """Courses tab, the course row opens the preview, its Open page button shows the course page."""
    _click(driver, "nav.tabs wa-tab.tab-courses")
    _wait_present(wait, "section.courses-tab li button")
    _click(driver, "section.courses-tab li button")
    _wait_present(wait, "section.course-detail li.course-concept")
    _click(driver, "section.course-detail button.btn.primary:not([disabled])")
    _wait_present(wait, "section.course-page")
    _wait_present(wait, "section.course-page li.course-concept")


SCREEN_SETUPS: dict[str, Callable[[Any, Any], None]] = {
    "quiz-run": _open_quiz_run,
    "quiz-run-loading": _open_quiz_run_loading,
    "course-page": _open_course_page,
}

# Screens with no way to reach them in the built extension. The caller chain was traced for each reason.
UNREACHABLE: dict[str, str] = {
    "quiz-end": (
        "no route: renderQuizEnd has no caller outside screens.ts; closeQuizRun (sidepanelHandlers) returns "
        "from a finished or stopped quiz run to the track detail or the Review tab, never to quiz-end"
    ),
    "exam-run": (
        "no route: renderExamRun (panel/examRun.tsx) is not imported by the running extension, so no handler "
        "opens the exam run; the exam run is a course-page surface served by the core, not the extension"
    ),
}

SCREENS: list[str] = list(SCREEN_SETUPS)


def test_group_ids_are_covered() -> None:
    assert not set(SCREEN_SETUPS) & set(UNREACHABLE)
    assert set(SCREEN_SETUPS) | set(UNREACHABLE) == GROUP_IDS


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", SCREENS)
def test_proto_study_shot(
    browser_name: str, color_scheme: str, screen: str, driver: Any, request: pytest.FixtureRequest
) -> None:
    routes: dict[str, Any] = {
        "/v1/tracks": STUB_TRACKS,
        "/v1/courses": STUB_COURSES,
        f"/v1/courses/{COURSE_ID}/regenerate-preview": COURSE_PREVIEW,
    }
    if screen == "quiz-run-loading":
        # Held until the finalizer sets the gate, so no request thread outlives the test.
        QUIZ_GATE.clear()
        request.addfinalizer(QUIZ_GATE.set)
        routes[QUIZ_MINI_PATH] = _gated_quiz_mini
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (base_url, wait, _received):
        # The course row opens only with an open_url (as in the learn shots), so the stub names its own port now.
        routes["/v1/courses"] = {
            **STUB_COURSES,
            "items": [{**STUB_COURSES["items"][0], "open_url": f"{base_url}/c/{COURSE_ID}"}],
        }

        prepared: list[int] = []

        def prepare() -> None:
            driver.get(panel_url(browser_name))
            _wait_present(wait, "nav.tabs")
            panel_window = driver.current_window_handle
            opened_before = set(driver.window_handles)
            SCREEN_SETUPS[screen](driver, wait)
            # Close the tabs the screen opened (the course row opens its open_url) and return to the panel.
            for handle in set(driver.window_handles) - opened_before:
                driver.switch_to.window(handle)
                driver.close()
            driver.switch_to.window(panel_window)
            prepared.append(1)

        shoot_widths(driver, screen, color_scheme, browser_name, prepare)
        # Every size of the plan must drive the screen once: a skipped width would leave a shot missing.
        assert len(prepared) == len(PLAN.sizes)
