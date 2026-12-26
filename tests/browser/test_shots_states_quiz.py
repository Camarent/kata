"""Screenshots of the quiz states: the question, the graded answer and the result, in the side panel and the card.

The panel quiz run opens from the track detail Quiz button; the card quiz run opens from the card's Quiz button
(on-page quiz). Both use the stub core: GET /quiz/mini answers one question, POST /quiz/answer grades the first
choice right, so the graded state shows its quote and the result state shows one Mark as Known button.
Each case asserts an element of its state before it shoots. Set KATA_BROWSER_SHOTS_DIR to write the PNGs
(see browser/shots.py); unset, the cases only drive the page.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import (
    deep_click,
    deep_exists,
    deep_find,
    deep_find_all,
    open_panel,
    panel_url,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import MINI_QUIZ_QUOTE, mini_quiz_routes, stub_core
from browser.study_e2e_support import PIN_EXPANDED_SELECTOR, open_main_card
from tests.browser.proto_shots import assert_group_ids_covered, shoot_widths, signed_in_panel
from tests.browser.shots import load_shot_plan
from tests.browser.test_assistant_e2e import WAIT_SECONDS
from tests.browser.test_float_quiz_on_page import FLOAT_PATH
from tests.browser.test_shots_proto_study import STUB_COURSES, STUB_TRACKS, _open_quiz_run

PLAN = load_shot_plan()

# The three stages a quiz screen is shot at: the question, the graded answer and the result screen.
STAGES: tuple[str, ...] = ("question", "graded", "result")
PANEL_ROOT = "section.quiz-run"
CARD_ROOT = ".card-quiz"
CARD_QUIZ_BUTTON = ".card-main .quiz"
MARK_KNOWN_LABEL = "Mark as Known"
QUIZ_QUESTION_TEXT = "What is a kata?"
QUIZ_CHOICES = ["a practised form", "a bird", "a tool", "a town"]
QUIZ_QUESTIONS = [
    {
        "id": 1,
        "question": QUIZ_QUESTION_TEXT,
        "choices": QUIZ_CHOICES,
        "source_url": "https://example.test/kata",
        "tier": 1,
        "licence": "CC-BY",
    }
]
# The states no test can reach in the built extension, with the caller chain traced for each.
RIGHT_MARK_MIN_GAP_PX = 4
UNREACHABLE: dict[str, str] = {
    "quiz-end": (
        "no route: renderQuizEnd has no caller outside screens.ts; closeQuizRun (sidepanelHandlers) returns "
        "from a finished or stopped quiz run to the track detail or the Review tab, never to quiz-end"
    ),
}
GROUP_IDS: frozenset[str] = frozenset(
    {
        "quiz-run-question",
        "quiz-run-graded",
        "quiz-run-result",
        "card-quiz-question",
        "card-quiz-graded",
        "card-quiz-result",
        "quiz-end",
    }
)


def _text(driver: Any, css: str) -> str:
    """The text of the first element matching css, piercing shadow roots; empty when none matches."""
    element = deep_find(driver, css)
    return (element.get_attribute("textContent") or "").strip() if element is not None else ""


def _drive_quiz(driver: Any, wait: Any, root: str, stage: str) -> None:
    """Brings the quiz under root to stage, asserting an element of that stage before it returns.

    The stub grades the first choice right, so the graded stage shows the quote; the result stage follows Next.
    """
    wait.until(lambda d: deep_exists(d, f"{root} p.question"))
    if stage == "question":
        assert _text(driver, f"{root} p.question") == QUIZ_QUESTION_TEXT
        choice_texts = [
            (el.get_attribute("textContent") or "").strip()
            for el in deep_find_all(driver, f"{root} .quiz-choice button")
        ]
        assert choice_texts == QUIZ_CHOICES
        return
    assert deep_click(driver, f"{root} .quiz-choice button"), (
        f"choice not clickable: {root} .quiz-choice button"
    )
    wait.until(lambda d: deep_exists(d, f"{root} .quiz-verdict"))
    if stage == "graded":
        assert MINI_QUIZ_QUOTE in _text(driver, f"{root} .quiz-quote")
        return
    assert deep_click(driver, f"{root} .quiz-verdict button.next"), f"Next not clickable: {root}"
    wait.until(lambda d: deep_exists(d, f"{root} .quiz-result-screen"))
    assert MARK_KNOWN_LABEL in _text(driver, f"{root} .quiz-concept")


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("stage", STAGES)
def test_panel_quiz_shot(browser_name: str, color_scheme: str, stage: str, driver: Any) -> None:
    routes: dict[str, Any] = {
        "/v1/tracks": STUB_TRACKS,
        "/v1/courses": STUB_COURSES,
        **mini_quiz_routes(QUIZ_QUESTIONS),
    }
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (
        _base_url,
        wait,
        _received,
    ):

        def prepare() -> None:
            driver.get(panel_url(browser_name))
            wait.until(lambda d: deep_exists(d, "nav.tabs"))
            _open_quiz_run(driver, wait)
            _drive_quiz(driver, wait, PANEL_ROOT, stage)

        prepared = shoot_widths(driver, f"quiz-run-{stage}", color_scheme, browser_name, prepare)
        # Every size of the plan must drive the screen once: a skipped width would leave a shot missing.
        assert len(prepared) == len(PLAN.sizes)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_card_graded_right_mark_has_gap_from_its_choice(
    driver: Any, page_server: str, browser_name: str, color_scheme: str
) -> None:
    # The card's "Right answer" mark sits beside its choice button: a gap keeps the two readable as items.
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    with stub_core(mini_quiz_routes(QUIZ_QUESTIONS)) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = WebDriverWait(driver, WAIT_SECONDS)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
        open_main_card(driver)
        assert deep_click(driver, CARD_QUIZ_BUTTON), (
            f"Quiz button not clickable: {CARD_QUIZ_BUTTON}"
        )
        _drive_quiz(driver, wait, CARD_ROOT, "graded")
        button = deep_find(driver, f"{CARD_ROOT} .quiz-choice button")
        mark = deep_find(driver, f"{CARD_ROOT} .quiz-choice .quiz-mark.right")
        assert button is not None and mark is not None, (
            "graded choice or its Right answer mark not found"
        )
        gap = mark.rect["x"] - (button.rect["x"] + button.rect["width"])
        assert gap >= RIGHT_MARK_MIN_GAP_PX, (
            f"Right answer mark {gap}px from its choice, want >= {RIGHT_MARK_MIN_GAP_PX}"
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("stage", STAGES)
def test_card_quiz_shot(
    driver: Any, page_server: str, browser_name: str, color_scheme: str, stage: str
) -> None:
    # The driver fixture skips first when selenium is missing, so this import is reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    with stub_core(mini_quiz_routes(QUIZ_QUESTIONS)) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = WebDriverWait(driver, WAIT_SECONDS)

        def prepare() -> None:
            driver.get(f"{page_server}{FLOAT_PATH}")
            wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
            open_main_card(driver)
            assert deep_click(driver, CARD_QUIZ_BUTTON), (
                f"Quiz button not clickable: {CARD_QUIZ_BUTTON}"
            )
            _drive_quiz(driver, wait, CARD_ROOT, stage)

        prepared = shoot_widths(driver, f"card-quiz-{stage}", color_scheme, browser_name, prepare)
        assert len(prepared) == len(PLAN.sizes)


def test_group_ids_are_covered() -> None:
    covered = {f"{prefix}-{stage}" for prefix in ("quiz-run", "card-quiz") for stage in STAGES}
    assert_group_ids_covered(covered, UNREACHABLE, GROUP_IDS)
