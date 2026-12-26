"""Screenshots of the floating card's study states: the daily session (pending and result), the explain-back
result and the calibrate question. Each case waits for an element of its state, asserts it, then shoots the
page; the card box must sit inside the window and off the pin. The shots write only when KATA_BROWSER_SHOTS_DIR
is set (shots.py). Runs once per browser and colour scheme (browser_name and color_scheme params, see conftest.py).

UNREACHABLE names the states no test can reach, with the reason; the reply of the task repeats them.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import deep_click, deep_exists, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import DAILY_POINT_IDS, stub_core, study_routes
from browser.study_e2e_support import (
    ANSWER_SELECTOR,
    click_assistant_button,
    click_daily_button,
    open_assistant,
    text_of,
    type_into,
)
from tests.browser.float_card_steps import (
    assert_fits_window_off_pin,
    open_card_from_pin,
    wait_for_pin,
)
from tests.browser.shots import load_shot_plan, set_viewport, shoot
from tests.browser.test_assistant_e2e import (
    CALIBRATE_LABEL,
    CALIBRATE_START_SELECTOR,
    CALIBRATE_YES_SELECTOR,
    CONCEPT_NAME,
    CONDUCTION_QUESTION,
    DAILY_LABEL,
    EXPLAIN_ANSWER,
    EXPLAIN_LABEL,
    COVERED_SELECTOR,
)
from tests.browser.test_shots_float import (
    FLOAT_PATH,
    PIN_EXPANDED_SELECTOR,
    STUDY_CARD_ROUTES,
    WAIT_SECONDS,
)
from tests.browser.test_study_modes_e2e import (
    CHECK_ANSWER,
    DAILY_ANSWER_SELECTOR,
    DAILY_QUESTION_SELECTOR,
    DAILY_VERDICT_SELECTOR,
    TYPED_ANSWER,
)

PLAN = load_shot_plan()
CARD_ASSISTANT_SELECTOR = ".card-assistant"
CARD_DAILY_SELECTOR = ".card-daily"
DAILY_FINISHED_SELECTOR = ".card-daily .daily-finished"
DAILY_NEXT_LABEL = "Next"
CHECK_EXPLANATION_LABEL = "Check my explanation"
CALIBRATE_PROBE_SELECTOR = ".card-calibrate .calibrate-question"


def _fresh_study_card_routes() -> dict[str, Any]:
    """STUDY_CARD_ROUTES with a fresh study_routes(): its calibration probe counter is stateful
    (CALIBRATION_PROBE_CAP probes, then done), and the shared module-level dict would hand a run
    that starts after four earlier calibrate tests an already-done reply."""
    return {**STUDY_CARD_ROUTES, **study_routes()}


UNREACHABLE: dict[str, str] = {
    "card-daily-grading": (
        "the grading wait shows only while the answer request is in flight; study_routes() answers "
        "the daily answer route at once and no test holds it. HeldReply (stub_core) is the way to "
        "reach the grading state; no test in this file wires it"
    ),
}


def _answer_daily_item(driver: Any, wait: Any, point_id: int) -> None:
    question = f"Daily question {point_id}"
    wait.until(lambda d: question in text_of(d, DAILY_QUESTION_SELECTOR))
    type_into(driver, DAILY_ANSWER_SELECTOR, TYPED_ANSWER)
    click_daily_button(driver, CHECK_ANSWER)
    wait.until(lambda d: deep_exists(d, DAILY_VERDICT_SELECTOR))
    click_daily_button(driver, DAILY_NEXT_LABEL)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_float_daily_pending_shot(
    driver: Any,
    page_server: str,
    browser_name: str,
    color_scheme: str,
    width: int,
    height: int,
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    with stub_core(STUDY_CARD_ROUTES) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        open_card_from_pin(driver, wait)
        open_assistant(driver)
        click_assistant_button(driver, DAILY_LABEL)
        wait.until(
            lambda d: f"Daily question {DAILY_POINT_IDS[0]}" in text_of(d, DAILY_QUESTION_SELECTOR)
        )
        assert deep_exists(driver, DAILY_ANSWER_SELECTOR) is True
        assert_fits_window_off_pin(wait, driver, CARD_DAILY_SELECTOR, width, height)
        shoot(driver, f"card-daily-pending-{color_scheme}", browser_name, width)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_float_daily_result_shot(
    driver: Any,
    page_server: str,
    browser_name: str,
    color_scheme: str,
    width: int,
    height: int,
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    with stub_core(STUDY_CARD_ROUTES) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        open_card_from_pin(driver, wait)
        open_assistant(driver)
        click_assistant_button(driver, DAILY_LABEL)
        for point_id in DAILY_POINT_IDS:
            _answer_daily_item(driver, wait, point_id)
        wait.until(lambda d: deep_exists(d, DAILY_FINISHED_SELECTOR))
        assert deep_exists(driver, DAILY_FINISHED_SELECTOR) is True
        assert_fits_window_off_pin(wait, driver, CARD_DAILY_SELECTOR, width, height)
        shoot(driver, f"card-daily-result-{color_scheme}", browser_name, width)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_float_explain_back_result_shot(
    driver: Any,
    page_server: str,
    browser_name: str,
    color_scheme: str,
    width: int,
    height: int,
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    with stub_core(STUDY_CARD_ROUTES) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        open_card_from_pin(driver, wait)
        open_assistant(driver)
        click_assistant_button(driver, EXPLAIN_LABEL)
        wait.until(lambda d: deep_exists(d, ANSWER_SELECTOR))
        type_into(driver, ANSWER_SELECTOR, EXPLAIN_ANSWER)
        click_assistant_button(driver, CHECK_EXPLANATION_LABEL)
        wait.until(lambda d: CONDUCTION_QUESTION in text_of(d, COVERED_SELECTOR))
        assert deep_exists(driver, COVERED_SELECTOR) is True
        assert_fits_window_off_pin(wait, driver, CARD_ASSISTANT_SELECTOR, width, height)
        shoot(driver, f"card-explain-back-result-{color_scheme}", browser_name, width)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_float_calibrate_question_shot(
    driver: Any,
    page_server: str,
    browser_name: str,
    color_scheme: str,
    width: int,
    height: int,
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    with stub_core(_fresh_study_card_routes()) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        open_card_from_pin(driver, wait)
        open_assistant(driver)
        click_assistant_button(driver, CALIBRATE_LABEL)
        wait.until(lambda d: deep_exists(d, CALIBRATE_START_SELECTOR))
        assert deep_click(driver, CALIBRATE_START_SELECTOR), "Start calibration not clickable"
        wait.until(lambda d: deep_exists(d, CALIBRATE_YES_SELECTOR))
        probe = text_of(driver, CALIBRATE_PROBE_SELECTOR)
        assert CONCEPT_NAME in probe, f"probe text: {probe!r}"
        assert_fits_window_off_pin(wait, driver, CARD_ASSISTANT_SELECTOR, width, height)
        shoot(driver, f"card-calibrate-question-{color_scheme}", browser_name, width)
