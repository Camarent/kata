"""Floating card fit proof: each study card and the daily card, once it has grown to its question, sits inside the
window and off the pin at 390x844 and 1280x800. At 390x500 the card scrolls, and its last button scrolls into view
and can be clicked. The card and stub routes and the open steps are those of test_shots_float.py.
Runs once per browser (browser_name param, see conftest.py).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import deep_find, deep_find_all, deep_exists, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.study_e2e_support import click_assistant_button, open_assistant, open_main_card
from tests.browser.shots import set_viewport
from tests.browser.test_shots_float import (
    CARD_CASES,
    DAILY_LINE_SELECTOR,
    FLOAT_PATH,
    PIN_EXPANDED_SELECTOR,
    STUDY_CARD_CASES,
    STUDY_CARD_ROUTES,
    StudyCardCase,
    WAIT_SECONDS,
    _click_when_present,
    _open_card_from_pin,
    _rect,
    _wait_for_pin,
)

FIT_SIZE = (390, 844)
WIDE_SIZE = (1280, 800)
SHORT_SIZE = (390, 500)
PIN_ROOT_SELECTOR = ".kata-float"
# The card's container is the positioned box the placement sets: the card root is its only child (placeCards).
CONTAINER_RECT_SCRIPT = (
    "const r = arguments[0].parentElement.getBoundingClientRect();"
    "return {left: r.left, top: r.top, right: r.right, bottom: r.bottom};"
)
CONTAINER_SCROLLABLE_SCRIPT = "const c = arguments[0].parentElement; return {scrollHeight: c.scrollHeight, clientHeight: c.clientHeight};"
DAILY_CASE = next(case for case in CARD_CASES if case.screen == "card-daily")


# The study modes (explain back, quiz me, calibrate) render inside the assistant card, which is the one placed box.
STUDY_CARD_ROOT_SELECTOR = ".card-assistant"


def _container_rect(driver: Any, selector: str) -> dict[str, float]:
    return driver.execute_script(CONTAINER_RECT_SCRIPT, deep_find(driver, selector))


def _fit_problem(driver: Any, selector: str, width: int, height: int) -> str | None:
    """Why the card's box is outside the window or on the pin; None when it is inside and off the pin."""
    card = _container_rect(driver, selector)
    pin = _rect(driver, PIN_ROOT_SELECTOR)
    if card["left"] < 0 or card["top"] < 0 or card["right"] > width or card["bottom"] > height:
        return f"{selector} box {card} is outside the {width}x{height} window"
    off_pin = (
        card["right"] <= pin["left"]
        or card["left"] >= pin["right"]
        or card["bottom"] <= pin["top"]
        or card["top"] >= pin["bottom"]
    )
    return None if off_pin else f"{selector} box {card} overlaps the pin {pin}"


def _assert_fits_window_off_pin(
    wait: Any, driver: Any, selector: str, width: int, height: int
) -> None:
    # The card grows after its question renders, and the placement follows on the next frame: wait for it to settle.
    from selenium.common.exceptions import TimeoutException

    try:
        wait.until(lambda d: _fit_problem(d, selector, width, height) is None)
    except TimeoutException:
        pass
    problem = _fit_problem(driver, selector, width, height)
    assert problem is None, problem


def _open_study_card(driver: Any, mode_label: str) -> None:
    # The same steps as test_float_study_card_shot: the main card, the assistant, then the study mode.
    open_main_card(driver)
    open_assistant(driver)
    click_assistant_button(driver, mode_label)


@pytest.mark.parametrize("width,height", [FIT_SIZE, WIDE_SIZE])
@pytest.mark.parametrize("case", STUDY_CARD_CASES, ids=lambda case: case.screen)
def test_study_card_fits_window_off_pin(
    driver: Any, page_server: str, browser_name: str, width: int, height: int, case: StudyCardCase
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
        _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        _open_study_card(driver, case.mode_label)
        wait.until(lambda d: deep_exists(d, case.ready_selector))
        _assert_fits_window_off_pin(wait, driver, STUDY_CARD_ROOT_SELECTOR, width, height)


@pytest.mark.parametrize("width,height", [FIT_SIZE, WIDE_SIZE])
def test_daily_card_fits_window_off_pin(
    driver: Any, page_server: str, browser_name: str, width: int, height: int
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    with stub_core(DAILY_CASE.routes) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        _open_card_from_pin(driver, wait)
        wait.until(lambda d: _click_when_present(d, DAILY_LINE_SELECTOR))
        wait.until(lambda d: deep_exists(d, DAILY_CASE.card_selector))
        _assert_fits_window_off_pin(wait, driver, DAILY_CASE.card_selector, width, height)


# The short-window case uses the study quiz: at 390x500 its question card is taller than the room above the pin
# (measured scrollHeight 484 vs 407 capped), so the card scrolls; the explain-back card fits there and never scrolls.
SHORT_WINDOW_CASE = next(case for case in STUDY_CARD_CASES if case.screen == "card-study-quiz")


def test_study_card_scrolls_in_short_window(
    driver: Any, page_server: str, browser_name: str
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    width, height = SHORT_SIZE
    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    case = SHORT_WINDOW_CASE
    with stub_core(STUDY_CARD_ROUTES) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        _open_study_card(driver, case.mode_label)
        wait.until(lambda d: deep_exists(d, case.ready_selector))
        _assert_fits_window_off_pin(wait, driver, STUDY_CARD_ROOT_SELECTOR, width, height)
        scroll = driver.execute_script(
            CONTAINER_SCROLLABLE_SCRIPT, deep_find(driver, STUDY_CARD_ROOT_SELECTOR)
        )
        assert scroll["scrollHeight"] > scroll["clientHeight"], (
            f"{STUDY_CARD_ROOT_SELECTOR} does not scroll"
        )
        buttons = deep_find_all(driver, f"{STUDY_CARD_ROOT_SELECTOR} button")
        assert buttons, f"{STUDY_CARD_ROOT_SELECTOR} has no button"
        last = buttons[-1]
        driver.execute_script("arguments[0].scrollIntoView({block: 'end'});", last)
        # A click on a covered or off-window element raises, so a clean click is the check.
        last.click()
