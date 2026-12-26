"""Screenshots of the assistant card and the source-add states of the side panel.

Card cases (float page, stub core): the assistant after a typed question, and the assistant explaining why its
study modes are unavailable (no scan match, so the card shows UNMATCHED_TEXT). Source-add cases (side panel,
stub core): the add-source form with text entered, the read in progress, and a read that failed.
Each case asserts an element of its state before it shoots. Set KATA_BROWSER_SHOTS_DIR to write the PNGs
(see browser/shots.py); unset, the cases only drive the page.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any

import pytest

from browser.panel_page import deep_exists, deep_find, deep_find_all, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import (
    ASSISTANT_REPLY_TEXT,
    JOB_PATH_PREFIX,
    graph_routes,
    stub_core,
    study_routes,
)
from browser.study_e2e_support import (
    ASK_BUTTON_SELECTOR,
    ASSISTANT_SELECTOR,
    PIN_EXPANDED_SELECTOR,
    click_assistant_button,
    open_assistant,
    open_main_card,
    text_of,
    type_into,
)
from tests.browser.proto_shots import shoot_widths, signed_in_panel
from tests.browser.shots import SHOTS_DIR_ENV, load_shot_plan, set_viewport, shoot
from tests.browser.test_assistant_e2e import (
    EXPLAIN_CONCEPT,
    EXPLAIN_CONCEPT_ID,
    FLOAT_PATH,
    GRAPH_PAGE,
    SCAN_ROUTES,
    WAIT_SECONDS,
)
from tests.browser.test_shots_proto_tracks import (
    ADD_SOURCE_BUTTON,
    BATCH_GOALS_PATH,
    HEALTH_PATH,
    HEALTH_OK,
    PASTE_TEXT_BOX,
    PASTE_TEXT_BUTTON,
    SOURCE_TEXT,
    STUB_BATCH_GOALS,
    STUB_TRACKS,
    _click,
    _open_source_add,
    _source_confirm_routes,
    _wait_present,
)

PLAN = load_shot_plan()

ASSISTANT_TURN_SELECTOR = ".card-assistant .assistant-turn-text"
ASSISTANT_REASON_SELECTOR = ".card-assistant p.assistant-reason"
FREE_TEXT_SELECTOR = ".card-assistant .assistant-free-text input"
SEND_LABEL = "Send"
ASKED_QUESTION = "What is conduction?"
FOLLOW_UP_QUESTION = "Does it need a medium?"
# Copy of the none reason in UNMATCHED_TEXT (extension/src/ui/card/cardAssistant.tsx): no scan has matched a concept.
UNMATCHED_NONE_TEXT = "No study concept matches this page. Scan the page in the panel first."
# The study routes with a scan and graph: the card has a matched concept, so the assistant's modes are open.
MATCHED_CARD_ROUTES: dict[str, Any] = {
    **SCAN_ROUTES,
    **graph_routes([], GRAPH_PAGE, EXPLAIN_CONCEPT_ID, EXPLAIN_CONCEPT),
    **study_routes(),
}
SOURCE_ADD_FORM = "section.source-add"
SOURCE_STATUS_SELECTOR = f"{SOURCE_ADD_FORM} p.status"
# A failed read leaves the add form for the confirm screen, which shows the failed line.
SOURCE_FAILED_SELECTOR = "section.source-confirm p.status.error"
SOURCE_READING_SELECTOR = f"{SOURCE_ADD_FORM} p.status:not(.error)"


def _turn_texts(driver: Any) -> list[str]:
    """The text of each assistant turn now; empty while the list re-renders, so the caller's wait polls again."""
    # The driver fixture skips first when selenium is missing, so this import is reached only with it.
    from selenium.common.exceptions import StaleElementReferenceException

    try:
        turns = deep_find_all(driver, ASSISTANT_TURN_SELECTOR)
        return [(turn.get_attribute("textContent") or "").strip() for turn in turns]
    except StaleElementReferenceException:
        return []


def _exists(driver: Any, selector: str) -> bool:
    return bool(driver.execute_script(f"return !!document.querySelector('{selector}')"))


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_assistant_typed_question_shot(
    driver: Any, page_server: str, browser_name: str, color_scheme: str, width: int, height: int
) -> None:
    # The driver fixture skips first when selenium is missing, so this import is reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    with stub_core(MATCHED_CARD_ROUTES) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
        open_main_card(driver)
        open_assistant(driver)
        # The stub's first turn post answers the base conversation; the second post answers with ASSISTANT_REPLY_TEXT.
        for question in (ASKED_QUESTION, FOLLOW_UP_QUESTION):
            type_into(driver, FREE_TEXT_SELECTOR, question)
            click_assistant_button(driver, SEND_LABEL)
        wait.until(lambda d: ASSISTANT_REPLY_TEXT in _turn_texts(d))
        shoot(driver, f"card-assistant-reply-{color_scheme}", browser_name, width)
        assert ASSISTANT_REPLY_TEXT in _turn_texts(driver)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("width,height", PLAN.sizes)
def test_assistant_unmatched_reason_shot(
    driver: Any, page_server: str, browser_name: str, color_scheme: str, width: int, height: int
) -> None:
    # The driver fixture skips first when selenium is missing, so this import is reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    set_viewport(driver, width, height)
    open_panel(driver, browser_name)
    # Study routes without the scan: the card has no matched concept, so the assistant gives the reason.
    with stub_core(study_routes()) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
        open_main_card(driver)
        ask_button = deep_find(driver, ASK_BUTTON_SELECTOR)
        assert ask_button is not None, ASK_BUTTON_SELECTOR
        ask_button.click()
        wait.until(lambda d: deep_exists(d, ASSISTANT_SELECTOR))
        wait.until(lambda d: deep_exists(d, ASSISTANT_REASON_SELECTOR))
        assert text_of(driver, ASSISTANT_REASON_SELECTOR).strip() == UNMATCHED_NONE_TEXT
        shoot(driver, f"card-assistant-unmatched-{color_scheme}", browser_name, width)


@dataclass(frozen=True)
class SourceAddCase:
    """One state of the add-source form: whether the read is submitted, the job the stub answers, and the element that shows it."""

    screen: str
    submit: bool
    job: dict[str, Any] | None
    ready_selector: str


SOURCE_ADD_CASES: tuple[SourceAddCase, ...] = (
    SourceAddCase("source-add-text", False, None, PASTE_TEXT_BOX),
    SourceAddCase("source-add-reading", True, {"status": "running"}, SOURCE_READING_SELECTOR),
    SourceAddCase(
        "source-confirm-failed",
        True,
        {"status": "failed", "output": {"error": "source_unreadable"}},
        SOURCE_FAILED_SELECTOR,
    ),
)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("case", SOURCE_ADD_CASES, ids=lambda case: case.screen)
def test_source_add_state_shot(
    driver: Any, browser_name: str, color_scheme: str, case: SourceAddCase
) -> None:
    routes: dict[str, Any] = {
        "/v1/tracks": STUB_TRACKS,
        HEALTH_PATH: HEALTH_OK,
        BATCH_GOALS_PATH: STUB_BATCH_GOALS,
    }
    if case.job is not None:
        routes = {**_source_confirm_routes(), **routes, f"{JOB_PATH_PREFIX}1": case.job}
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (
        _base_url,
        wait,
        _received,
    ):

        def prepare() -> None:
            driver.get(panel_url(browser_name))
            _wait_present(wait, "nav.tabs")
            _open_source_add(driver, wait)
            _click(driver, PASTE_TEXT_BUTTON)
            _wait_present(wait, PASTE_TEXT_BOX)
            box = driver.find_element("css selector", PASTE_TEXT_BOX)
            box.send_keys(SOURCE_TEXT)
            # The shot must show the entered text, so check the value before it is submitted or shot.
            wait.until(
                lambda d: d.find_element("css selector", PASTE_TEXT_BOX).get_attribute("value")
                == SOURCE_TEXT
            )
            if case.submit:
                _click(driver, ADD_SOURCE_BUTTON)
            wait.until(lambda d: _exists(d, case.ready_selector))
            assert _exists(driver, case.ready_selector) is True

        found = shoot_widths(driver, case.screen, color_scheme, browser_name, prepare)
        # One result per size; a PNG exists for each size exactly when KATA_BROWSER_SHOTS_DIR is set.
        expected = bool(os.environ.get(SHOTS_DIR_ENV))
        assert found == [expected] * len(PLAN.sizes)
