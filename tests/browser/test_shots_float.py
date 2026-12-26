"""Floating menu proof: screenshots of the floating pin in both states, the main card after a scan, and the
page-changed prompt after a scan of a lesson page; and a real-mouse drag.

The built content.js runs on float.html (no stub core, no harness bundle). The pin root is
`.kata-float` (extension/src/ui/card/pin.tsx); its data-screen is "pin" when expanded and
"pin-collapsed" when collapsed. The shots write only when KATA_BROWSER_SHOTS_DIR is set (shots.py).
The card and prompt cases run the scan from the pin on float.html and on the lesson page, against the stub core.
The drag moves the pin with ActionChains (click_and_hold, move_by_offset, release) and checks that
its rect moved and stays inside the window. Runs once per browser (browser_name param, see conftest.py).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import pytest

from browser.panel_page import deep_exists, deep_find, deep_find_all, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import graph_routes, mini_quiz_routes, stub_core, study_routes
from browser.study_e2e_support import (
    ANSWER_SELECTOR,
    click_assistant_button,
    open_assistant,
    open_main_card,
)
from tests.browser.shots import load_shot_plan, set_viewport, shoot
from tests.browser.test_assistant_e2e import (
    CALIBRATE_LABEL,
    CALIBRATE_START_SELECTOR,
    EXPLAIN_CONCEPT,
    EXPLAIN_CONCEPT_ID,
    EXPLAIN_LABEL,
    GRAPH_PAGE,
    QUIZ_LABEL,
    SCAN_ROUTES,
)
from tests.browser.test_shots_panel_scan import STUB_ROUTES_DONE

PLAN = load_shot_plan()
FLOAT_PATH = "/float.html"
LESSON_PATH = "/lesson.html"
# Shot screens this file draws; test_shots_helper leaves them out of the panel screen check.
# Card screens and their callers (each has a stub route, so none is left out):
#   card-quiz: .card-main .quiz (Quiz) -> showQuiz -> requestMiniQuiz -> GET /quiz/mini (mini_quiz_routes)
#   card-daily: .card-main .daily-line (shown once the daily count loads) -> showDaily -> dailyApi
#     -> /v1/study/daily (study_routes)
#   card-assistant: .card-main .assistant (Ask kata) -> showAssistant -> assistantApi
#     -> /v1/study/assistant/conversations (study_routes)
#   card-explain-back: .card-main .assistant -> showAssistant -> .card-assistant mode Explain it back
#     -> CardExplainBack (needs the scan's matched concept: SCAN_ROUTES, graph_routes) -> study_routes
#   card-study-quiz: .card-main .assistant -> showAssistant -> .card-assistant mode Quiz me
#     -> CardStudyQuiz -> study_routes (quiz routes)
#   card-calibrate: .card-main .assistant -> showAssistant -> .card-assistant mode Calibrate
#     -> CardCalibrate (needs the matched concept, as above) -> study_routes (calibration routes)
# No card is left out: each of the study cards has its stub route in study_routes or graph_routes.
FLOAT_SCREENS = (
    "pin",
    "pin-collapsed",
    "card-main",
    "page-changed",
    "card-quiz",
    "card-assistant",
    "card-daily",
    "card-explain-back",
    "card-study-quiz",
    "card-calibrate",
)
PIN_ROOT_SELECTOR = ".kata-float"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
PIN_COLLAPSED_SELECTOR = ".kata-float[data-screen='pin-collapsed']"
COLLAPSE_BUTTON_SELECTOR = ".kata-float .x"
# The drag grip span (pin.ts, class "drag"): the only element whose pointerdown starts a drag.
DRAG_HANDLE_SELECTOR = ".kata-float .drag"
MASCOT_SELECTOR = ".kata-float .pinwrap .pinbtn"
CARD_SELECTOR = ".card-main"
SCAN_BUTTON_SELECTOR = ".card-main .scan"
STOP_BUTTON_SELECTOR = ".card-scan .stop"
RUNNING_STATUS_SELECTOR = ".card-scan .status.scanning"
PAGE_CHANGED_SELECTOR = ".page-changed"
# Appends a paragraph to the lesson page so the scanned page reads as changed.
PAGE_CHANGE_SCRIPT = (
    "const p = document.createElement('p'); p.textContent = 'Changed'; document.body.append(p);"
)
RECT_SCRIPT = "const r = arguments[0].getBoundingClientRect();return {left: r.left, top: r.top, right: r.right, bottom: r.bottom};"
WAIT_SECONDS = 10
DRAG_DX = -40
DRAG_DY = -40
DRAG_VIEWPORT = (1280, 800)


def _wait_for_pin(driver: Any, wait: Any, selector: str) -> None:
    wait.until(lambda d: deep_exists(d, selector))


def _rect(driver: Any, selector: str) -> Any:
    # The float pin lives in the overlay shadow root, so its rect is read from the deep-found element.
    return driver.execute_script(RECT_SCRIPT, deep_find(driver, selector))


def _collapse_pin(driver: Any, wait: Any) -> None:
    # onCollapse (pin.tsx) is a no-op once collapsed, so a re-click inside one wait is safe.
    # A click can land before the pin is wired, so the click is retried until the collapsed pin exists.
    from selenium.common.exceptions import StaleElementReferenceException

    def collapsed_or_clicked(d: Any) -> bool:
        if deep_exists(d, PIN_COLLAPSED_SELECTOR):
            return True
        button = deep_find(d, COLLAPSE_BUTTON_SELECTOR)
        if button is not None:
            try:
                button.click()
            except StaleElementReferenceException:
                return False
        return deep_exists(d, PIN_COLLAPSED_SELECTOR)

    wait.until(collapsed_or_clicked)


def _click_when_present(driver: Any, selector: str) -> bool:
    """Click the deep-found element; False while it is not in the page yet."""
    element = deep_find(driver, selector)
    if element is None:
        return False
    element.click()
    return True


def _start_scan_from_pin(driver: Any, wait: Any) -> None:
    # The card is closed at first: the mascot opens it, then its idle scan button starts the scan.
    wait.until(lambda d: _click_when_present(d, MASCOT_SELECTOR))
    wait.until(lambda d: deep_exists(d, CARD_SELECTOR))
    wait.until(lambda d: _click_when_present(d, SCAN_BUTTON_SELECTOR))


QUIZ_BUTTON_SELECTOR = ".card-main .quiz"
ASSISTANT_BUTTON_SELECTOR = ".card-main .assistant"
DAILY_LINE_SELECTOR = ".card-main .daily-line"
QUIZ_CARD_SELECTOR = ".card-quiz"
ASSISTANT_CARD_SELECTOR = ".card-assistant"
DAILY_CARD_SELECTOR = ".card-daily"
QUIZ_QUESTIONS: list[dict[str, Any]] = [
    {
        "id": 1,
        "question": "What is a kata?",
        "choices": ["a practised form", "a bird", "a tool", "a town"],
        "source_url": "https://example.test/kata",
        "tier": 1,
        "licence": "CC-BY",
    },
]


@dataclass(frozen=True)
class CardCase:
    """One card screen: the stub routes it needs, the pin-card control that opens it, and its own root element."""

    screen: str
    routes: dict[str, Any]
    open_selector: str
    card_selector: str


CARD_CASES: tuple[CardCase, ...] = (
    CardCase(
        "card-quiz", mini_quiz_routes(QUIZ_QUESTIONS), QUIZ_BUTTON_SELECTOR, QUIZ_CARD_SELECTOR
    ),
    CardCase("card-daily", study_routes(), DAILY_LINE_SELECTOR, DAILY_CARD_SELECTOR),
    CardCase("card-assistant", study_routes(), ASSISTANT_BUTTON_SELECTOR, ASSISTANT_CARD_SELECTOR),
)


def _open_card_from_pin(driver: Any, wait: Any) -> None:
    # The card is closed at first: the mascot opens the main card.
    wait.until(lambda d: _click_when_present(d, MASCOT_SELECTOR))
    wait.until(lambda d: deep_exists(d, CARD_SELECTOR))


# The study routes of the explain-back and calibrate modes need the page's matched concept: the scan of the
# page (SCAN_ROUTES) and its graph (graph_routes) give it, as test_assistant_e2e does.
STUDY_CARD_ROUTES: dict[str, Any] = {
    **SCAN_ROUTES,
    **graph_routes([], GRAPH_PAGE, EXPLAIN_CONCEPT_ID, EXPLAIN_CONCEPT),
    **study_routes(),
}


@dataclass(frozen=True)
class StudyCardCase:
    """One study mode of the assistant card: its mode button label and the element that shows it is ready."""

    screen: str
    mode_label: str
    ready_selector: str


STUDY_CARD_CASES: tuple[StudyCardCase, ...] = (
    StudyCardCase("card-explain-back", EXPLAIN_LABEL, ANSWER_SELECTOR),
    StudyCardCase("card-study-quiz", QUIZ_LABEL, ANSWER_SELECTOR),
    StudyCardCase("card-calibrate", CALIBRATE_LABEL, CALIBRATE_START_SELECTOR),
)


def test_every_float_screen_is_in_shot_plan() -> None:
    missing = [screen for screen in FLOAT_SCREENS if screen not in PLAN.screens]
    assert missing == [], f"float screens missing from shot_screens.json: {', '.join(missing)}"


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
@pytest.mark.parametrize("case", CARD_CASES, ids=lambda case: case.screen)
def test_float_card_shot(
    driver: Any,
    page_server: str,
    browser_name: str,
    color_scheme: str,
    width: int,
    height: int,
    case: CardCase,
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    with stub_core(case.routes) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        _open_card_from_pin(driver, wait)
        wait.until(lambda d: _click_when_present(d, case.open_selector))
        wait.until(lambda d: deep_exists(d, case.card_selector))
        assert deep_exists(driver, case.card_selector) is True
        shoot(driver, f"{case.screen}-{color_scheme}", browser_name, width)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
@pytest.mark.parametrize("case", STUDY_CARD_CASES, ids=lambda case: case.screen)
def test_float_study_card_shot(
    driver: Any,
    page_server: str,
    browser_name: str,
    color_scheme: str,
    width: int,
    height: int,
    case: StudyCardCase,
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
        open_main_card(driver)
        open_assistant(driver)
        click_assistant_button(driver, case.mode_label)
        wait.until(lambda d: deep_exists(d, case.ready_selector))
        assert deep_exists(driver, case.ready_selector) is True
        shoot(driver, f"{case.screen}-{color_scheme}", browser_name, width)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_float_shots(
    driver: Any, page_server: str, browser_name: str, color_scheme: str, width: int, height: int
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
    assert len(deep_find_all(driver, PIN_EXPANDED_SELECTOR)) == 1
    assert deep_find_all(driver, PIN_COLLAPSED_SELECTOR) == []
    shoot(driver, f"pin-{color_scheme}", browser_name, width)

    _collapse_pin(driver, wait)
    assert len(deep_find_all(driver, PIN_COLLAPSED_SELECTOR)) == 1
    assert deep_find_all(driver, PIN_EXPANDED_SELECTOR) == []
    shoot(driver, f"pin-collapsed-{color_scheme}", browser_name, width)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_float_card_main_after_scan_shot(
    driver: Any, page_server: str, browser_name: str, color_scheme: str, width: int, height: int
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    with stub_core({"/jobs": {"id": 1}, "/jobs/1": {"status": "running"}}) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        _start_scan_from_pin(driver, wait)
        wait.until(lambda d: deep_exists(d, RUNNING_STATUS_SELECTOR))
        # Stop returns the card to its main screen, the state the shot names card-main.
        wait.until(lambda d: _click_when_present(d, STOP_BUTTON_SELECTOR))
        wait.until(lambda d: deep_exists(d, SCAN_BUTTON_SELECTOR))
        assert deep_exists(driver, CARD_SELECTOR) is True
        assert deep_exists(driver, RUNNING_STATUS_SELECTOR) is False
        shoot(driver, f"card-main-{color_scheme}", browser_name, width)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_page_changed_prompt_shot(
    driver: Any, page_server: str, browser_name: str, color_scheme: str, width: int, height: int
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(STUB_ROUTES_DONE, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{LESSON_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
        _start_scan_from_pin(driver, wait)
        # The page is watched once its scan is done: change it on each poll until the prompt shows.
        wait.until(lambda d: any(request.endswith("/jobs/1") for request in received))

        def prompt_after_change(d: Any) -> bool:
            d.execute_script(PAGE_CHANGE_SCRIPT)
            return deep_exists(d, PAGE_CHANGED_SELECTOR)

        wait.until(prompt_after_change)
        assert deep_exists(driver, PAGE_CHANGED_SELECTOR) is True
        shoot(driver, f"page-changed-{color_scheme}", browser_name, width)


def test_float_drag_moves_inside_window(driver: Any, page_server: str) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    width, height = DRAG_VIEWPORT
    driver.set_window_size(width, height)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    _wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)

    before = _rect(driver, PIN_ROOT_SELECTOR)
    grip = deep_find(driver, DRAG_HANDLE_SELECTOR)
    ActionChains(driver).move_to_element(grip).click_and_hold().move_by_offset(
        DRAG_DX, DRAG_DY
    ).release().perform()
    after = _rect(driver, PIN_ROOT_SELECTOR)
    inner_width = driver.execute_script("return window.innerWidth")
    inner_height = driver.execute_script("return window.innerHeight")

    assert (after["left"], after["top"]) != (before["left"], before["top"])
    assert after["left"] >= 0 and after["top"] >= 0
    assert after["right"] <= inner_width and after["bottom"] <= inner_height
