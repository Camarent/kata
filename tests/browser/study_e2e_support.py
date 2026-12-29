"""Shared parts of the end-to-end study tests: a scanned page with the assistant card open on the real stack.

The tests run against the real core server, the real worker and the fake model, as the scan truth test
does (scan_e2e_support.py), whose fixtures and sign-in are reused. The page is scanned from the floating
card, so the signed-in person has met its points and the card knows the page's one study concept. The
card helpers here are shared with test_assistant_e2e.py.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import partial
from typing import Any
from urllib.parse import urlsplit

from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser.fake_anthropic import (
    FAKE_HOST,
    MESSAGES_PATH,
    LinePlan,
    RecordedRequest,
    StudyPlan,
    line_reply,
)
from browser.panel_page import deep_click, deep_exists, deep_find, deep_find_all
from browser.scan_e2e_support import (
    PAGE_PATH,
    QUIET_WAIT_SECONDS,
    SCAN_WAIT_SECONDS,
    jobs_rows,
    open_page_and_signed_in_panel,
    quiet_condition,
    start_panel_scan,
)
from browser.waits import wait_until

PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
PIN_COLLAPSED_SELECTOR = ".kata-float[data-screen='pin-collapsed']"
COLLAPSED_ICON_SELECTOR = ".kata-float[data-screen='pin-collapsed'] .pinhandle .pinbtn"
COLLAPSE_SELECTOR = ".kata-float .pinwrap .x"
CARD_MAIN_SELECTOR = ".card-main"
SCAN_BUTTON_SELECTOR = ".card-main .scan"
SCAN_DONE_SELECTOR = ".card-scan .scan-again"
SCAN_BACK_SELECTOR = ".card-scan .back"
ASK_BUTTON_SELECTOR = ".card-main .assistant"
ASSISTANT_SELECTOR = ".card-assistant"
ASSISTANT_BUTTON_SELECTOR = ".card-assistant button"
DAILY_BUTTON_SELECTOR = ".card-daily button"
ANSWER_SELECTOR = ".card-assistant .study-turn-answer"
VERDICT_SELECTOR = ".card-assistant .study-turn-verdict"
ERROR_SELECTOR = ".card-assistant .err"
WAIT_SECONDS = 30
# The card queues a joke for the scan wait; this worker does not run that kind, so it stays queued.
IGNORED_KINDS = ("jokes.fetch",)

CONCEPT = "Photosynthesis"
CONVERT_QUESTION = "What does photosynthesis convert?"
STORE_QUESTION = "Where does photosynthesis store the energy?"
# One concept, so Explain it back and Calibrate have one match. Both answers are longer than the exact
# grading limit, so a typed answer that differs goes to the model.
STUDY_SCAN_PLAN = LinePlan(
    classify_area="Biology",
    classify_topic="Plant energy",
    extract_concepts={CONCEPT: CONCEPT},
    graph_reply="\n".join(
        [
            "TOPIC: Biology > Plant energy",
            f"CONCEPT: {CONCEPT}",
            f"POINT: {CONVERT_QUESTION} | It converts light energy into chemical energy"
            " | Photosynthesis converts light energy into chemical energy | core",
            f"POINT: {STORE_QUESTION} | It stores the energy in glucose molecules"
            " | chemical energy stored in glucose | core",
        ]
    ),
    match_reply="ANSWER: new | confidence: high | reason: They are different concepts.",
)


@dataclass(frozen=True, slots=True)
class Stack:
    """The services one study test runs on: the browser, its pages and the real core's database."""

    driver: Any
    browser_name: str
    page_server: str
    oidc_core: str
    fake_idp: FakeIdp
    db: ScratchDatabase


def text_of(driver: Any, css: str) -> str:
    """The text of the first element matching css in the card shadow root, or empty when none.

    Also empty when a redraw replaced the element between the find and the read, so a wait asks again.
    """
    from selenium.common.exceptions import StaleElementReferenceException

    element = deep_find(driver, css)
    if element is None:
        return ""
    try:
        return element.get_attribute("textContent") or ""
    except StaleElementReferenceException:
        return ""


def wait_text(driver: Any, css: str, text: str, seconds: float = WAIT_SECONDS) -> None:
    """Wait until the first element matching css holds text."""
    wait_until(driver, seconds, lambda d: text in text_of(d, css))


def wait_exists(driver: Any, css: str, seconds: float = WAIT_SECONDS) -> None:
    wait_until(driver, seconds, lambda d: deep_exists(d, css))


def click_assistant_button(driver: Any, label: str) -> None:
    """Waits for the enabled assistant button whose text is label, then clicks it with WebDriver.

    The button is scrolled into view first: a button below the card's fold is outside the viewport,
    and WebDriver refuses to click an element it cannot bring into view
    (ElementNotInteractableException), so a covered or hidden button fails the click.
    """

    def clicked(d: Any) -> bool:
        for button in deep_find_all(d, ASSISTANT_BUTTON_SELECTOR):
            if (button.get_attribute("textContent") or "").strip() == label and button.is_enabled():
                d.execute_script("arguments[0].scrollIntoView({block: 'center'})", button)
                button.click()
                return True
        return False

    wait_until(driver, WAIT_SECONDS, clicked)


def click_daily_button(driver: Any, label: str) -> None:
    """Waits for the daily card's button whose text is label, then clicks it with a script click.

    The daily card's answer row sits in a region the layout clips, so WebDriver reports its button
    not interactable and not displayed and a real click is not possible; a script click presses it.
    The button must still render a box: a hidden button (no bounding rect) fails here instead of
    passing the click.
    """

    def clicked(d: Any) -> bool:
        for button in deep_find_all(d, DAILY_BUTTON_SELECTOR):
            if (button.get_attribute("textContent") or "").strip() == label:
                rendered = d.execute_script(
                    "const r = arguments[0].getBoundingClientRect(); return r.width > 0 && r.height > 0;",
                    button,
                )
                assert rendered, label
                d.execute_script("arguments[0].click()", button)
                return True
        return False

    wait_until(driver, WAIT_SECONDS, clicked)


def type_into(driver: Any, css: str, text: str) -> None:
    wait_exists(driver, css)
    box = deep_find(driver, css)
    assert box is not None, f"no box: {css}"
    box.send_keys(text)


def open_main_card(driver: Any) -> None:
    """Opens the float's main card from its collapsed icon, collapsing an expanded float first."""
    wait_until(
        driver,
        WAIT_SECONDS,
        lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR) or deep_exists(d, PIN_COLLAPSED_SELECTOR),
    )
    if deep_exists(driver, PIN_EXPANDED_SELECTOR):
        assert deep_click(driver, COLLAPSE_SELECTOR), COLLAPSE_SELECTOR
    wait_exists(driver, PIN_COLLAPSED_SELECTOR)
    icon = deep_find(driver, COLLAPSED_ICON_SELECTOR)
    assert icon is not None, f"collapsed icon not found: {COLLAPSED_ICON_SELECTOR}"
    icon.click()
    wait_exists(driver, CARD_MAIN_SELECTOR)


def open_assistant(driver: Any) -> None:
    """Scans the page from the main card, then opens the assistant from the main card."""
    assert deep_click(driver, SCAN_BUTTON_SELECTOR), SCAN_BUTTON_SELECTOR
    wait_exists(driver, SCAN_DONE_SELECTOR, SCAN_WAIT_SECONDS)
    assert deep_click(driver, SCAN_BACK_SELECTOR), SCAN_BACK_SELECTOR
    wait_exists(driver, CARD_MAIN_SELECTOR)
    assert deep_click(driver, ASK_BUTTON_SELECTOR), ASK_BUTTON_SELECTOR
    wait_exists(driver, ASSISTANT_SELECTOR)


def open_study_card(stack: Stack, anthropic: str) -> None:
    """Signs in, scans the study page and leaves the assistant card open on it, with the jobs quiet.

    The panel's scan comes first: only it queues the page graph, so the person meets the points. The
    card's own scan then gives the card its study concept.
    """
    page, panel = open_page_and_signed_in_panel(
        stack.driver,
        stack.browser_name,
        stack.page_server,
        stack.oidc_core,
        stack.fake_idp,
        anthropic,
        PAGE_PATH,
    )
    start_panel_scan(stack.driver, panel, PAGE_PATH)
    wait_until(
        stack.driver,
        SCAN_WAIT_SECONDS,
        lambda _d: any(
            kind == "scan.extract" and status == "done" for _, kind, status in jobs_rows(stack.db)
        ),
    )
    wait_quiet(stack)
    stack.driver.switch_to.window(page)
    open_main_card(stack.driver)
    open_assistant(stack.driver)
    wait_quiet(stack)


def wait_quiet(stack: Stack) -> None:
    """Wait until every job is finished and no new one appears."""
    wait_until(stack.driver, QUIET_WAIT_SECONDS, quiet_condition(stack.db, IGNORED_KINDS))


def answers(study: StudyPlan) -> Any:
    """The fake model's reply function for the study scan plan and `study`."""
    return partial(line_reply, plan=STUDY_SCAN_PLAN, study=study)


def assert_only_fake_model(requests: list[RecordedRequest]) -> None:
    """Every model call went to the fake's Messages path on 127.0.0.1."""
    for request in requests:
        assert request.path == MESSAGES_PATH, request.path
        assert urlsplit(f"//{request.headers['host']}").hostname == FAKE_HOST, request.headers


def user_id_of(db: ScratchDatabase) -> int:
    """The signed-in person: the owner of the scanned page."""
    with db.connect() as conn:
        row = conn.execute("SELECT DISTINCT user_id FROM kg_sources").fetchall()
    assert len(row) == 1, row
    return int(row[0][0])
