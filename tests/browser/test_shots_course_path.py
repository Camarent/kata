"""Screenshots at 360 px of the course path screens, in both colour schemes.

The screens: the outline of a planned path (track detail Generate course), the lessons of a path (opened from the
Today lesson step), the lesson check with a wrong answer on a known concept and an open question, the track detail
with the no_sources refusal, Today with the lesson step, and the floating card's daily session with the lesson step.
Each case waits for the text it shoots, checks that its new elements lie inside the window and that the page has no
horizontal scroll. Set KATA_BROWSER_SHOTS_DIR to write the PNGs (see browser/shots.py).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, deep_find, deep_find_all, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import StatusReply, stub_core, study_routes
from tests.browser.float_card_steps import click_when_present, open_card_from_pin, wait_for_pin
from tests.browser.proto_seed import TRACK_DEADLINE, TRACK_NAME
from tests.browser.proto_shots import assert_selector_inside_window, signed_in_panel
from tests.browser.shots import load_shot_plan, set_viewport, shoot

PLAN = load_shot_plan()

# The narrowest phone width the path screens must fit; the height only sets the viewport.
WIDTH = 360
HEIGHT = 780
FLOAT_PATH = "/float.html"
FLOAT_WAIT_SECONDS = 10
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
DAILY_LINE_SELECTOR = ".card-main .daily-line"
DAILY_CARD_SELECTOR = ".card-daily"
TODAY_TAB_SELECTOR = "nav.tabs wa-tab.tab-today"
TRACKS_TAB_SELECTOR = "nav.tabs wa-tab.tab-tracks"
# The document is no wider than the window: a horizontal scroll would cut the new elements at 360 px.
NO_HORIZONTAL_SCROLL_SCRIPT = "return document.documentElement.scrollWidth <= window.innerWidth;"

TRACK_ID = 1
GOAL_ID = 2
GOAL_NAME = "Read the TCP chapter"
COURSE_ID = 4
LESSON_ID = 21
LESSON_TITLE = "Heat transfer"
LONG_TITLE = "Reading the TCP handshake, slow start and congestion control in one lesson with a very long title"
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
STUB_GOAL = {
    "id": GOAL_ID,
    "track_id": TRACK_ID,
    "name": GOAL_NAME,
    "deadline": TRACK_DEADLINE,
    "created_at": "2026-01-01T00:00:00Z",
    "known": 2,
    "total": 5,
    "progress": 0.4,
    "velocity_per_day": 0.2,
    "pace": "slow",
    "projected_finish": None,
}
GOAL_ROUTES: dict[str, Any] = {
    "/v1/tracks": STUB_TRACKS,
    "/v1/tracks/goals": {"goals": {str(TRACK_ID): [STUB_GOAL]}},
    f"/v1/tracks/{TRACK_ID}": STUB_TRACKS["items"][0],
    f"/v1/tracks/{TRACK_ID}/goals": [STUB_GOAL],
    f"/v1/tracks/{TRACK_ID}/goals/{GOAL_ID}/sources": [],
}
PLAN_ROUTE = f"/v1/tracks/{TRACK_ID}/goals/{GOAL_ID}/course"
COURSE_PATH_ROUTE = f"/v1/courses/{COURSE_ID}/path"
# Today's next step: the daily read names a lesson of the path; the Today card opens the path from it.
NEXT_STEP_LESSON = {
    "kind": "lesson",
    "goal_name": GOAL_NAME,
    "concept_name": None,
    "course_id": COURSE_ID,
    "lesson_id": LESSON_ID,
    "lesson_title": LESSON_TITLE,
}
LESSON_DAILY = {"items": [], "next_step": NEXT_STEP_LESSON}
LESSON_STEP_TEXT = f"Next step: lesson {LESSON_TITLE} for {GOAL_NAME}."
# The copy the screens show; the waits below name the text they shoot.
FAILED_STATE_WORD = "Could not be written"
ASK_KNOWN_TEXT = (
    "You already know this concept. kata asks before it changes the state of a known concept."
)
NO_SOURCES_TEXT = "This goal has no source to plan from. Add a source to the track first, then generate the course."
PATH_FIELDS = {
    "course_id": COURSE_ID,
    "goal_id": GOAL_ID,
    "next_lesson_id": None,
    "open_url": None,
    "publish_state": "none",
    "title": GOAL_NAME,
}


def _lesson(lesson_id: int, title: str, status: str, **fields: Any) -> dict[str, Any]:
    base = {
        "id": lesson_id,
        "title": title,
        "status": status,
        "concepts": [],
        "check": [],
        "error": None,
    }
    return {**base, **fields}


OUTLINE_PATH = {
    **PATH_FIELDS,
    "accepted": False,
    "lessons": [
        _lesson(
            1, LONG_TITLE, "planned", concepts=[{"id": 11, "label": "Vectors", "state": "new"}]
        ),
        _lesson(2, "Slow start", "planned"),
        _lesson(3, "Fast retransmit", "planned"),
    ],
}
# One lesson in each state: done, ready, being written, could not be written, and planned (the next lesson is ready).
LESSONS_PATH = {
    **PATH_FIELDS,
    "accepted": True,
    "next_lesson_id": 2,
    "lessons": [
        _lesson(1, "Handshake", "done"),
        _lesson(
            2, "Slow start", "ready", concepts=[{"id": 12, "label": "Windows", "state": "learning"}]
        ),
        _lesson(3, "Fast retransmit", "generating"),
        _lesson(4, "Loss recovery", "failed", error="unknown"),
        _lesson(5, "Timers", "planned"),
    ],
}
# The check of a ready lesson: a wrong answer on a known concept, and a question still open.
CHECK_PATH = {
    **PATH_FIELDS,
    "accepted": True,
    "next_lesson_id": 2,
    "lessons": [
        _lesson(
            2,
            "Slow start",
            "ready",
            concepts=[{"id": 11, "label": "Vectors", "state": "known"}],
            check=[
                {
                    "index": 0,
                    "question": "Which layer carries the segment?",
                    "choices": ["Network", "Transport"],
                    "answered": True,
                    "choice": 0,
                    "correct": False,
                    "right_index": 1,
                },
                {
                    "index": 1,
                    "question": "Which field numbers the bytes?",
                    "choices": ["Checksum", "Sequence number"],
                    "answered": False,
                    "choice": None,
                    "correct": None,
                    "right_index": None,
                },
            ],
        )
    ],
}


def _lesson_routes(path: dict[str, Any]) -> dict[str, Any]:
    return {**GOAL_ROUTES, "/v1/study/daily": LESSON_DAILY, COURSE_PATH_ROUTE: path}


def _click(driver: Any, selector: str) -> None:
    driver.execute_script("document.querySelector(arguments[0]).click()", selector)


def _click_enabled(driver: Any, wait: Any, selector: str) -> None:
    wait.until(
        lambda d: d.execute_script(
            "const el = document.querySelector(arguments[0]); return !!el && !el.disabled;",
            selector,
        )
    )
    _click(driver, selector)


def _wait_present(wait: Any, selector: str) -> None:
    wait.until(
        lambda d: d.execute_script("return !!document.querySelector(arguments[0])", selector)
    )


def _shown_text(element: Any) -> str:
    # An input shows its value, other elements their text.
    value = element.get_property("value")
    return value if isinstance(value, str) else element.get_property("textContent")


def _shows_text(driver: Any, selector: str, text: str) -> bool:
    return any(text in _shown_text(element) for element in deep_find_all(driver, selector))


def _assert_no_horizontal_scroll(driver: Any) -> None:
    assert driver.execute_script(NO_HORIZONTAL_SCROLL_SCRIPT), (
        "the page scrolls sideways at the 360 px window"
    )


def _open_track_detail(driver: Any, wait: Any) -> None:
    _click(driver, TRACKS_TAB_SELECTOR)
    _wait_present(wait, "section.tracks-tab button.open-track")
    _click(driver, "section.tracks-tab button.open-track")
    _wait_present(wait, "section.track-detail .goal-date")


def _generate_from_detail(driver: Any, wait: Any) -> None:
    _open_track_detail(driver, wait)
    _click_enabled(driver, wait, "section.track-detail .generate-course")


def _open_path_from_today(driver: Any, wait: Any) -> None:
    _click(driver, TODAY_TAB_SELECTOR)
    _wait_present(wait, "section.today .today-suggestion .today-action")
    _click(driver, "section.today .today-suggestion .today-action")
    _wait_present(wait, "section.path-lessons")


def _shoot_case(
    driver: Any,
    browser_name: str,
    color_scheme: str,
    screen: str,
    navigate: Any,
    inside: tuple[str, ...],
    *,
    loaded_selector: str,
    loaded_text: str,
) -> None:
    """Shoot one path screen at the 360 px window.

    The case navigates, waits until loaded_text shows in an element matching loaded_selector, then checks the
    new elements inside the window and the page without a horizontal scroll, then writes the PNG.
    """
    # selenium is imported inside the test, as test_shots_panel_scan does: collection must not need it.
    webdriver_wait = pytest.importorskip("selenium.webdriver.support.ui").WebDriverWait
    set_viewport(driver, WIDTH, HEIGHT)
    navigate()
    webdriver_wait(driver, PANEL_WAIT_SECONDS).until(
        lambda d: _shows_text(d, loaded_selector, loaded_text)
    )
    for selector in inside:
        # The panel scrolls down: bring the element into view, then check it lies inside the window.
        element = deep_find(driver, selector)
        assert element is not None, f"no element matches {selector}"
        driver.execute_script("arguments[0].scrollIntoView({block: 'center'})", element)
        assert_selector_inside_window(driver, selector)
    _assert_no_horizontal_scroll(driver)
    shoot(driver, f"{screen}-{color_scheme}", browser_name, WIDTH)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_path_outline_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    routes = {**GOAL_ROUTES, PLAN_ROUTE: OUTLINE_PATH}
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (_, wait, _):
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        title_input = "section.path-outline .path-lesson-title input"
        _shoot_case(
            driver,
            browser_name,
            color_scheme,
            "path-outline",
            lambda: _generate_from_detail(driver, wait),
            ("section.path-outline", title_input),
            loaded_selector=title_input,
            loaded_text=LONG_TITLE,
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_path_lessons_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    with signed_in_panel(driver, browser_name, color_scheme, _lesson_routes(LESSONS_PATH)) as (
        _,
        wait,
        _,
    ):
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        failed_state = 'section.path-lessons .path-status[data-status="failed"]'
        _shoot_case(
            driver,
            browser_name,
            color_scheme,
            "path-lessons",
            lambda: _open_path_from_today(driver, wait),
            (failed_state,),
            loaded_selector=failed_state,
            loaded_text=FAILED_STATE_WORD,
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_path_check_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    with signed_in_panel(driver, browser_name, color_scheme, _lesson_routes(CHECK_PATH)) as (
        _,
        wait,
        _,
    ):
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        check_note = "section.path-lessons .lesson-check fieldset p"
        _shoot_case(
            driver,
            browser_name,
            color_scheme,
            "path-check",
            lambda: _open_path_from_today(driver, wait),
            ("section.path-lessons .lesson-check",),
            loaded_selector=check_note,
            loaded_text=ASK_KNOWN_TEXT,
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_track_detail_no_sources_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    routes = {**GOAL_ROUTES, PLAN_ROUTE: StatusReply(409, {"detail": {"code": "no_sources"}})}
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (_, wait, _):
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        notice = "section.track-detail .generate-notice"
        _shoot_case(
            driver,
            browser_name,
            color_scheme,
            "track-detail-no-sources",
            lambda: _generate_from_detail(driver, wait),
            (notice,),
            loaded_selector=notice,
            loaded_text=NO_SOURCES_TEXT,
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_today_lesson_step_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    with signed_in_panel(driver, browser_name, color_scheme, _lesson_routes(LESSONS_PATH)) as (
        _,
        wait,
        _,
    ):
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        step = "section.today .today-suggestion p"
        _shoot_case(
            driver,
            browser_name,
            color_scheme,
            "today-lesson-step",
            lambda: _click(driver, TODAY_TAB_SELECTOR),
            ("section.today .today-suggestion .today-action",),
            loaded_selector=step,
            loaded_text=LESSON_STEP_TEXT,
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_float_daily_lesson_step_shot(
    driver: Any, page_server: str, browser_name: str, color_scheme: str
) -> None:
    # The floating card's daily session with no items shows the lesson step of the path.
    webdriver_wait = pytest.importorskip("selenium.webdriver.support.ui").WebDriverWait
    routes = {**study_routes(), "/v1/study/daily": LESSON_DAILY}
    set_viewport(driver, WIDTH, HEIGHT)
    open_panel(driver, browser_name)
    with stub_core(routes) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = webdriver_wait(driver, FLOAT_WAIT_SECONDS)
        wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        open_card_from_pin(driver, wait)
        daily_rest = f"{DAILY_CARD_SELECTOR} .daily-rest"
        _shoot_case(
            driver,
            browser_name,
            color_scheme,
            "float-daily-lesson-step",
            lambda: wait.until(lambda d: click_when_present(d, DAILY_LINE_SELECTOR)),
            (daily_rest,),
            loaded_selector=daily_rest,
            loaded_text=LESSON_STEP_TEXT,
        )
