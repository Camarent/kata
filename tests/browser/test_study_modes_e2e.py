"""Browser proof: Quiz me, the daily session, Explain it back and Calibrate on the assistant card, real stack.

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
    EXPLAIN_BACK_MARKER,
    GRADE_MARKER,
    RecordedRequest,
    StudyPlan,
    fake_anthropic,
    study_prompts,
)
from browser.panel_page import deep_click, deep_find_all
from browser.study_e2e_support import (
    ANSWER_SELECTOR,
    CONCEPT,
    CONVERT_QUESTION,
    STORE_QUESTION,
    VERDICT_SELECTOR,
    Stack,
    answers,
    assert_only_fake_model,
    click_assistant_button,
    click_daily_button,
    open_study_card,
    text_of,
    type_into,
    user_id_of,
    wait_exists,
    wait_quiet,
    wait_text,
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

GRADE_WAIT_SECONDS = 60
STATUS_SELECTOR = ".card-assistant .study-turn-status"
QUESTION_SELECTOR = ".card-assistant .study-turn-question"
PROGRESS_SELECTOR = ".card-assistant .quiz-progress"
NEXT_SELECTOR = ".card-assistant .study-turn-next"
RESULTS_SELECTOR = ".card-assistant .quiz-results li"
DAILY_ANSWER_SELECTOR = ".card-daily .study-turn-answer"
DAILY_QUESTION_SELECTOR = ".card-daily .study-turn-question"
DAILY_VERDICT_SELECTOR = ".card-daily .study-turn-verdict"
DAILY_ERROR_SELECTOR = ".card-daily .err"
COVERED_SELECTOR = ".card-assistant .study-turn-covered"
MISSED_SELECTOR = ".card-assistant .study-turn-missed"
PROBE_SELECTOR = ".card-calibrate .calibrate-question"
FINISH_SELECTOR = ".card-calibrate .calibrate-finish"
CHECK_ANSWER = "Check answer"
TYPED_ANSWER = "I am not sure, perhaps it makes sugar somehow"
EXPLANATION = "Plants turn sunlight into a sugar store"
OTHER_QUESTION = "What does another user's page say?"


def seed_other_users_point(db: ScratchDatabase) -> None:
    """A shared core point whose only source is a page another user scanned."""
    with db.connect(autocommit=True) as conn:
        user = conn.execute("INSERT INTO users (name) VALUES ('other') RETURNING id").fetchone()
        concept = conn.execute(
            "INSERT INTO kg_concepts (name, norm_name) VALUES ('Osmosis', 'osmosis') RETURNING id"
        ).fetchone()
        assert user is not None and concept is not None
        point = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
            "VALUES (%s, %s, 'another answer', 'core', 'recall', 'other-point') RETURNING id",
            (concept[0], OTHER_QUESTION),
        ).fetchone()
        source = conn.execute(
            "INSERT INTO kg_sources (user_id, page_key, url) "
            "VALUES (%s, 'other-page', 'https://example.test/other') RETURNING id",
            (user[0],),
        ).fetchone()
        assert point is not None and source is not None
        conn.execute(
            "INSERT INTO kg_point_sources (point_id, source_id) VALUES (%s, %s)",
            (point[0], source[0]),
        )


def seed_due_known_point(db: ScratchDatabase, user_id: int) -> None:
    """Makes the store-energy point due for review and its concept Known."""
    with db.connect(autocommit=True) as conn:
        point = conn.execute(
            "SELECT id, concept_id FROM kg_points WHERE question = %s", (STORE_QUESTION,)
        ).fetchone()
        assert point is not None
        conn.execute(
            "INSERT INTO study_point_state "
            "(user_id, point_id, stability, difficulty, reps, last_seen, next_review) "
            "VALUES (%s, %s, 1, 5, 1, now() - interval '3 days', now() - interval '1 day')",
            (user_id, point[0]),
        )
        conn.execute(
            "INSERT INTO study_known (user_id, concept_id, state, confidence, basis) "
            "VALUES (%s, %s, 'known', 'provisional', 'user')",
            (user_id, point[1]),
        )


def known_state(db: ScratchDatabase, user_id: int) -> str:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT state FROM study_known WHERE user_id = %s", (user_id,)
        ).fetchone()
    assert row is not None
    return str(row[0])


def answer_quiz_question(stack: Stack) -> str:
    """Answers the question on screen, waits for its verdict and returns the question."""
    driver = stack.driver
    question = text_of(driver, QUESTION_SELECTOR)
    type_into(driver, ANSWER_SELECTOR, TYPED_ANSWER)
    click_assistant_button(driver, CHECK_ANSWER)
    wait_text(driver, VERDICT_SELECTOR, "partial", GRADE_WAIT_SECONDS)
    return question


@pytest.mark.browser
def test_quiz_me_grades_the_scanned_questions_through_the_model(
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
    release = threading.Event()
    reply = answers(study)

    def held_grade(body: dict[str, Any]) -> str:
        """Holds the grade answer until the test has seen the waiting line."""
        text: str = reply(body)
        if text.startswith("GRADE|"):
            release.wait(GRADE_WAIT_SECONDS)
        return text

    with fake_anthropic(requests, answer_for=held_grade) as anthropic:
        try:
            open_study_card(stack, anthropic)
            seed_other_users_point(db)
            click_assistant_button(driver, "Quiz me")
            wait_exists(driver, ANSWER_SELECTOR)
            # The other user's point is not in the quiz: it holds the two points of the scanned page.
            assert text_of(driver, PROGRESS_SELECTOR) == "Question 1 of 2"
            first = text_of(driver, QUESTION_SELECTOR)
            assert first in (CONVERT_QUESTION, STORE_QUESTION)
            type_into(driver, ANSWER_SELECTOR, TYPED_ANSWER)
            click_assistant_button(driver, CHECK_ANSWER)
            wait_text(driver, STATUS_SELECTOR, "Checking...")
        finally:
            release.set()
        wait_text(driver, VERDICT_SELECTOR, "partial", GRADE_WAIT_SECONDS)
        assert deep_click(driver, NEXT_SELECTOR), NEXT_SELECTOR
        wait_text(driver, PROGRESS_SELECTOR, "Question 2 of 2")
        second = answer_quiz_question(stack)
        assert deep_click(driver, NEXT_SELECTOR), NEXT_SELECTOR
        wait_exists(driver, RESULTS_SELECTOR)
        results = [n.get_attribute("textContent") for n in deep_find_all(driver, RESULTS_SELECTOR)]

        assert results == [f"{first}: partial", f"{second}: partial"]
        assert {first, second} == {CONVERT_QUESTION, STORE_QUESTION}
        grade_prompts = study_prompts(requests, GRADE_MARKER)
        assert len(grade_prompts) == 2
        assert f"Question: {first}" in grade_prompts[0]
        assert f"Learner answer: {TYPED_ANSWER}" in grade_prompts[0]
        assert study_prompts(requests, ASSISTANT_MARKER) == []
        assert_only_fake_model(requests)


@pytest.mark.browser
def test_daily_session_shows_a_model_verdict_and_lowers_a_known_concept(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    stack = Stack(driver, browser_name, page_server, oidc_core, fake_idp, db)
    study = StudyPlan(grade_verdict="wrong")
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=answers(study)) as anthropic:
        open_study_card(stack, anthropic)
        user_id = user_id_of(db)
        seed_due_known_point(db, user_id)

        click_assistant_button(driver, "Today's five minutes")
        wait_text(driver, DAILY_QUESTION_SELECTOR, STORE_QUESTION)
        type_into(driver, DAILY_ANSWER_SELECTOR, TYPED_ANSWER)
        click_daily_button(driver, CHECK_ANSWER)
        wait_text(driver, DAILY_VERDICT_SELECTOR, "wrong", GRADE_WAIT_SECONDS)

        assert text_of(driver, DAILY_ERROR_SELECTOR) == ""
        wait_until(driver, GRADE_WAIT_SECONDS, lambda _d: known_state(db, user_id) == "learning")
        assert len(study_prompts(requests, GRADE_MARKER)) == 1
        assert_only_fake_model(requests)


@pytest.mark.browser
def test_explain_it_back_checks_the_explanation_once_and_shows_the_points(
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

        click_assistant_button(driver, "Explain it back")
        type_into(driver, ANSWER_SELECTOR, EXPLANATION)
        click_assistant_button(driver, "Check my explanation")
        wait_exists(driver, COVERED_SELECTOR, GRADE_WAIT_SECONDS)
        wait_quiet(stack)

        covered = text_of(driver, COVERED_SELECTOR)
        missed = text_of(driver, MISSED_SELECTOR)
        assert (CONVERT_QUESTION in covered) != (STORE_QUESTION in covered), covered
        other = STORE_QUESTION if CONVERT_QUESTION in covered else CONVERT_QUESTION
        assert other in missed, (covered, missed)
        holding = [r for r in requests if EXPLANATION in r.body]
        assert len(holding) == 1, holding
        assert len(study_prompts(requests, EXPLAIN_BACK_MARKER)) == 1
        assert study_prompts(requests, ASSISTANT_MARKER) == []
        assert_only_fake_model(requests)


@pytest.mark.browser
def test_calibrate_names_the_concept_and_makes_no_model_call(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    stack = Stack(driver, browser_name, page_server, oidc_core, fake_idp, db)
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=answers(StudyPlan())) as anthropic:
        open_study_card(stack, anthropic)
        before = len(requests)

        click_assistant_button(driver, "Calibrate")
        click_assistant_button(driver, "Start calibration")
        wait_text(driver, PROBE_SELECTOR, CONCEPT)
        click_assistant_button(driver, "Yes, I know it")
        wait_exists(driver, FINISH_SELECTOR)

        assert f"Concepts set known: {CONCEPT}." in text_of(driver, FINISH_SELECTOR)
        wait_quiet(stack)
        assert len(requests) == before, requests[before:]
