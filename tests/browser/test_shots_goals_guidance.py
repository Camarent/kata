"""Screenshots at 360 px of the goals and daily guidance screens, in both colour schemes.

The screens: the Goals tab list with a dated goal, track detail with a goal date, Today with a next step, Today
with the weekly pace card, Today with the first-run card, the floating card's daily session with a next step, and
Settings with the daily reminder. Each case checks that its new elements lie inside the window and that the page
has no horizontal scroll. Set KATA_BROWSER_SHOTS_DIR to write the PNGs (see browser/shots.py).

The case that sets a goal date in Goals and then reads Today's next step lives in the same file: the stub core
receives the PATCH of the goal, and Today shows the next step the stub answers once the date is saved.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, deep_exists, open_panel, panel_url
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session
from browser.stub_core import stub_core, study_routes
from tests.browser.float_card_steps import click_when_present, open_card_from_pin, wait_for_pin
from tests.browser.proto_seed import TRACK_DEADLINE, TRACK_NAME
from tests.browser.proto_shots import assert_selector_inside_window, signed_in_panel
from tests.browser.shots import load_shot_plan, set_viewport, shoot

PLAN = load_shot_plan()

# The narrowest phone width the panel must fit; the height only sets the viewport.
WIDTH = 360
HEIGHT = 780
FLOAT_PATH = "/float.html"
FLOAT_WAIT_SECONDS = 10
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
DAILY_LINE_SELECTOR = ".card-main .daily-line"
DAILY_CARD_SELECTOR = ".card-daily"
SETTINGS_BUTTON_SELECTOR = ".panel-head wa-button.open-settings"
TODAY_TAB_SELECTOR = "nav.tabs wa-tab.tab-today"
TRACKS_TAB_SELECTOR = "nav.tabs wa-tab.tab-tracks"
# The document is no wider than the window: a horizontal scroll would cut the new elements at 360 px.
NO_HORIZONTAL_SCROLL_SCRIPT = "return document.documentElement.scrollWidth <= window.innerWidth;"

TRACK_ID = 1
GOAL_ID = 2
GOAL_NAME = "Read the TCP chapter"
NEW_GOAL_DATE = "2027-03-01"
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
# A dated goal with progress: the Goals list shows its goal line and pace, the detail its goal date.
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
    # The track detail reads the track, its goals and the goal's sources; without them it shows no goal date.
    f"/v1/tracks/{TRACK_ID}": STUB_TRACKS["items"][0],
    f"/v1/tracks/{TRACK_ID}/goals": [STUB_GOAL],
    f"/v1/tracks/{TRACK_ID}/goals/{GOAL_ID}/sources": [],
}
# Today's next step: the daily read names the goal that needs a source, with no daily items to review.
NEXT_STEP = {"kind": "add_source", "goal_name": GOAL_NAME, "concept_name": None}
NEXT_STEP_DAILY = {"items": [], "next_step": NEXT_STEP}
NEXT_STEP_TEXT = f"Next step: add a source to {GOAL_NAME}."
# The first-run record with no step done and not skipped: the Today tab shows the first-run card.
FIRST_RUN_RECORD = {"steps": {"goal": False, "model": False, "firstPage": False}, "skipped": False}
# The weekly pace card needs the dated goals of the loaded tracks; the stored dismissal is absent.
GOAL_DATE_SELECTOR = "section.track-detail .goal-date"


def _assert_no_horizontal_scroll(driver: Any) -> None:
    assert driver.execute_script(NO_HORIZONTAL_SCROLL_SCRIPT), (
        "the page scrolls sideways at the 360 px window"
    )


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _wait_present(wait: Any, selector: str) -> None:
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{selector}')"))


def _open_tracks(driver: Any, wait: Any) -> None:
    _click(driver, TRACKS_TAB_SELECTOR)
    _wait_present(wait, "section.tracks-tab button.open-track")


def _open_track_detail(driver: Any, wait: Any) -> None:
    _open_tracks(driver, wait)
    _click(driver, "section.tracks-tab button.open-track")
    _wait_present(wait, GOAL_DATE_SELECTOR)


def _open_today(driver: Any, wait: Any) -> None:
    _click(driver, TODAY_TAB_SELECTOR)
    _wait_present(wait, "section.today")


def _open_settings_home(driver: Any, wait: Any) -> None:
    _click(driver, SETTINGS_BUTTON_SELECTOR)
    _wait_present(wait, "section.settings-notify")


def _seed(driver: Any, key: str, value: Any) -> None:
    reply = driver.execute_async_script(SEED_SCRIPT, key, value)
    assert reply == {"ok": True}, reply


def _shoot_panel_screen(
    driver: Any,
    browser_name: str,
    color_scheme: str,
    screen: str,
    navigate: Any,
    inside: tuple[str, ...],
) -> None:
    """Shoot one panel screen at the 360 px window: the new elements inside it, no horizontal scroll, then the PNG."""
    # selenium is imported inside the test, as test_shots_panel_scan does: collection must not need it.
    webdriver_wait = pytest.importorskip("selenium.webdriver.support.ui").WebDriverWait
    set_viewport(driver, WIDTH, HEIGHT)
    navigate()
    for selector in inside:
        # The panel fills Today after its reads return: wait for each new element before measuring it.
        webdriver_wait(driver, PANEL_WAIT_SECONDS).until(lambda d, s=selector: deep_exists(d, s))
        assert_selector_inside_window(driver, selector)
    _assert_no_horizontal_scroll(driver)
    shoot(driver, f"{screen}-{color_scheme}", browser_name, WIDTH)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_goals_list_dated_goal_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    with signed_in_panel(driver, browser_name, color_scheme, dict(GOAL_ROUTES)) as (
        _,
        wait,
        _received,
    ):
        set_viewport(driver, WIDTH, HEIGHT)
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        _shoot_panel_screen(
            driver,
            browser_name,
            color_scheme,
            "goals-list-dated",
            lambda: _open_tracks(driver, wait),
            ("section.tracks-tab .goal-line", "section.tracks-tab .pace"),
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_track_detail_goal_date_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    with signed_in_panel(driver, browser_name, color_scheme, dict(GOAL_ROUTES)) as (
        _,
        wait,
        _received,
    ):
        set_viewport(driver, WIDTH, HEIGHT)
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        _shoot_panel_screen(
            driver,
            browser_name,
            color_scheme,
            "track-detail-goal-date",
            lambda: _open_track_detail(driver, wait),
            (GOAL_DATE_SELECTOR, f"{GOAL_DATE_SELECTOR} .save-goal-date"),
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_today_next_step_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    routes = {**GOAL_ROUTES, "/v1/study/daily": NEXT_STEP_DAILY}
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (_, wait, _received):
        set_viewport(driver, WIDTH, HEIGHT)
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        _shoot_panel_screen(
            driver,
            browser_name,
            color_scheme,
            "today-next-step",
            lambda: _open_today(driver, wait),
            ("section.today .today-suggestion",),
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_today_pace_card_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    with signed_in_panel(driver, browser_name, color_scheme, dict(GOAL_ROUTES)) as (
        _,
        wait,
        _received,
    ):
        set_viewport(driver, WIDTH, HEIGHT)
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        _shoot_panel_screen(
            driver,
            browser_name,
            color_scheme,
            "today-pace",
            lambda: _open_today(driver, wait),
            ("section.today .today-pace",),
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_today_first_run_card_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    with signed_in_panel(driver, browser_name, color_scheme, dict(GOAL_ROUTES)) as (
        _,
        wait,
        _received,
    ):
        _seed(driver, "firstRun", FIRST_RUN_RECORD)
        set_viewport(driver, WIDTH, HEIGHT)
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        _shoot_panel_screen(
            driver,
            browser_name,
            color_scheme,
            "today-first-run",
            lambda: _open_today(driver, wait),
            ("section.today .today-first-run",),
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_float_daily_next_step_shot(
    driver: Any, page_server: str, browser_name: str, color_scheme: str
) -> None:
    # The floating card's daily session with no items shows the next step the daily read names.
    webdriver_wait = pytest.importorskip("selenium.webdriver.support.ui").WebDriverWait
    routes = {**study_routes(), "/v1/study/daily": NEXT_STEP_DAILY}
    set_viewport(driver, WIDTH, HEIGHT)
    open_panel(driver, browser_name)
    with stub_core(routes) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = webdriver_wait(driver, FLOAT_WAIT_SECONDS)
        wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        open_card_from_pin(driver, wait)
        wait.until(lambda d: click_when_present(d, DAILY_LINE_SELECTOR))
        # The card draws its loading line first: wait for the line the daily read fills in.
        wait.until(lambda d: deep_exists(d, f"{DAILY_CARD_SELECTOR} .daily-rest"))
        assert_selector_inside_window(driver, f"{DAILY_CARD_SELECTOR} .daily-rest")
        _assert_no_horizontal_scroll(driver)
        shoot(driver, f"float-daily-next-step-{color_scheme}", browser_name, WIDTH)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_settings_reminder_shot(browser_name: str, color_scheme: str, driver: Any) -> None:
    with signed_in_panel(driver, browser_name, color_scheme, dict(GOAL_ROUTES)) as (
        _,
        wait,
        _received,
    ):
        set_viewport(driver, WIDTH, HEIGHT)
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        _shoot_panel_screen(
            driver,
            browser_name,
            color_scheme,
            "settings-reminder",
            lambda: _open_settings_home(driver, wait),
            (
                "section.settings-notify .settings-notify-switch",
                "section.settings-notify .settings-notify-time",
            ),
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_goal_date_saved_then_today_shows_next_step(
    browser_name: str, color_scheme: str, driver: Any
) -> None:
    # The daily read answers no next step until the goal's PATCH has arrived; the panel reads it at its start.
    patch_path = f"/v1/tracks/{TRACK_ID}/goals/{GOAL_ID}"
    bodies: list[str] = []
    routes: dict[str, Any] = {**GOAL_ROUTES, patch_path: {**STUB_GOAL, "deadline": NEW_GOAL_DATE}}
    with signed_in_panel(driver, browser_name, color_scheme, routes, bodies) as (_, wait, received):
        routes["/v1/study/daily"] = lambda: (
            NEXT_STEP_DAILY if f"PATCH {patch_path}" in received else {"items": []}
        )
        set_viewport(driver, WIDTH, HEIGHT)
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        _open_track_detail(driver, wait)
        driver.execute_script(
            f"const field = document.querySelector('{GOAL_DATE_SELECTOR} input[name=\"goalDate\"]');"
            f" field.value = '{NEW_GOAL_DATE}';"
            f" document.querySelector('{GOAL_DATE_SELECTOR} .save-goal-date').click();"
        )
        wait.until(lambda d: f"PATCH {patch_path}" in received)
        # The goal save does not re-read the daily guidance: the panel shows the step on its next start.
        driver.get(panel_url(browser_name))
        _wait_present(wait, "nav.tabs")
        _open_today(driver, wait)
        wait.until(
            lambda d: d.execute_script(
                "const el = document.querySelector('section.today .today-suggestion p');"
                " return !!el && el.textContent.trim() === arguments[0];",
                NEXT_STEP_TEXT,
            )
        )
    patch_index = received.index(f"PATCH {patch_path}")
    assert json.loads(bodies[patch_index]) == {"deadline": NEW_GOAL_DATE}, bodies[patch_index]
