"""Browser proof: Ask on the assistant card, with a selection and as a follow-up, against the real stack.

Shared fixtures and helpers live in study_e2e_support.py and scan_e2e_support.py. Chrome only.
"""

from __future__ import annotations

import sys
import threading
from pathlib import Path
from typing import Any

import pytest

from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser import oidc_harness, scan_e2e_support
from browser.fake_anthropic import (
    ASSISTANT_MARKER,
    RecordedRequest,
    StudyPlan,
    fake_anthropic,
    study_prompts,
)
from browser.panel_page import deep_click, deep_find_all
from browser.study_e2e_support import (
    Stack,
    answers,
    assert_only_fake_model,
    open_study_card,
    type_into,
    wait_quiet,
)
from browser.waits import wait_until

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))

# Re-exported so pytest registers the harness and scan fixtures for this module.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core
dev_db_env = oidc_harness.dev_db_env
browser_name = scan_e2e_support.browser_name
granted_hosts = scan_e2e_support.granted_hosts
worker = scan_e2e_support.worker

INPUT_SELECTOR = ".card-assistant .assistant-free-text input"
SEND_SELECTOR = ".card-assistant .send"
KATA_TEXT_SELECTOR = ".card-assistant .assistant-turn.kata .assistant-turn-text"
DATA_BEGIN = "<<<DATA BEGIN>>>"
DATA_END = "<<<DATA END>>>"
SELECT_SCRIPT = """
const range = document.createRange();
range.selectNodeContents(document.querySelector('#lesson p'));
const selection = getSelection();
selection.removeAllRanges();
selection.addRange(range);
return selection.toString();
"""
ANSWER_WAIT_SECONDS = 60


def ask(stack: Stack, question: str, answer: str, *, select: bool = False) -> str:
    """Types the question (then selects page text when asked), sends it and waits for the answer.

    Returns the selected text, or empty. The selection is made after typing: typing moves it.
    """
    driver = stack.driver
    type_into(driver, INPUT_SELECTOR, question)
    selected = str(driver.execute_script(SELECT_SCRIPT)) if select else ""
    assert deep_click(driver, SEND_SELECTOR), SEND_SELECTOR

    def answered(d: Any) -> bool:
        return any(
            node.get_attribute("textContent") == answer
            for node in deep_find_all(d, KATA_TEXT_SELECTOR)
        )

    wait_until(driver, ANSWER_WAIT_SECONDS, answered)
    wait_quiet(stack)
    return selected


@pytest.mark.browser
def test_ask_sends_the_question_without_a_selection_and_shows_the_answer(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    stack = Stack(driver, browser_name, page_server, oidc_core, fake_idp, db)
    study = StudyPlan()
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=answers(study)) as anthropic:
        open_study_card(stack, anthropic)
        before = len(requests)

        ask(stack, "Why are leaves green?", study.answer)

        assert len(requests) == before + 1, requests[before:]
        (prompt,) = study_prompts(requests, ASSISTANT_MARKER)
        assert "Learner question: Why are leaves green?" in prompt
        assert "Selected text" not in prompt
        assert_only_fake_model(requests)


@pytest.mark.browser
def test_ask_with_a_selection_sends_the_selected_text_between_the_markers(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    stack = Stack(driver, browser_name, page_server, oidc_core, fake_idp, db)
    study = StudyPlan()
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=answers(study)) as anthropic:
        open_study_card(stack, anthropic)
        before = len(requests)

        selected = ask(stack, "What is this about?", study.answer, select=True)

        assert selected.startswith("Photosynthesis converts light energy"), selected
        assert len(requests) == before + 1, requests[before:]
        (prompt,) = study_prompts(requests, ASSISTANT_MARKER)
        block = prompt[prompt.index(DATA_BEGIN) : prompt.index(DATA_END)]
        assert f"Selected text: {selected}" in block, prompt
        assert_only_fake_model(requests)


@pytest.mark.browser
def test_follow_up_question_carries_the_first_turns_and_shows_the_second_answer(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    stack = Stack(driver, browser_name, page_server, oidc_core, fake_idp, db)
    study = StudyPlan()
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=answers(study)) as anthropic:
        open_study_card(stack, anthropic)
        before = len(requests)
        ask(stack, "Why are leaves green?", study.answer)
        assert len(requests) == before + 1, requests[before:]

        ask(stack, "And why not red?", study.follow_up)

        assert len(requests) == before + 2, requests[before:]
        first, second = study_prompts(requests, ASSISTANT_MARKER)
        assert "Earlier" not in first
        assert "Earlier user turn: Why are leaves green?" in second
        assert f"Earlier kata turn: {study.answer}" in second
        assert_only_fake_model(requests)
