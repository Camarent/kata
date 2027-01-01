"""Tutor check grade (task-4): the learner answer to a check question is graded and recorded as evidence."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.jobs.queue import get_job
from kata_core.storage.learning_record import KNOWN_STATE, NEW_STATE, record_mark
from kata_core.storage.lower_questions import concept_record
from kata_core.study.assistant import start_conversation
from kata_core.study.assistant_reply import apply_reply as apply_assistant_reply
from kata_core.study.assistant_reply import queue_reply
from kata_core.study.asks import ASSISTANT, CHECK_GRADE, Ask, ask_from_job
from kata_core.study.lines import parse_reply
from kata_core.study.prompts import LINE_FIELDS
from kata_core.study.tutor_check import apply_reply, queue_check_grade
from support.concepts import seed_concept
from support.scratch_db import ScratchDatabase

REPLY_TEXT = "A lease is a timed claim the page describes."
CHECK_QUESTION = "What holds the cell together?"
ANSWER = "a membrane"
REASON = "the membrane holds it"


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _check_turn(conn: psycopg.Connection[Any], user: int, concept: int) -> tuple[int, int]:
    """Store a tutor reply with a check question on `concept`; return (conversation, check turn)."""
    conversation = start_conversation(conn, user, "assistant", "", "Cells")
    job_id = queue_reply(conn, user, conversation, "Cells", "what is a lease?", "", concept, 0)
    job = get_job(conn, job_id, user)
    assert job is not None
    reply = f"REPLY|{REPLY_TEXT}\nCHECK|1|{CHECK_QUESTION}\n"
    apply_assistant_reply(conn, ask_from_job(job), parse_reply(reply, LINE_FIELDS[ASSISTANT]).lines)
    row = conn.execute(
        "SELECT id FROM study_turns WHERE conversation_id = %s AND ref_kind = 'tutor_check'",
        (conversation,),
    ).fetchone()
    assert row is not None
    return conversation, int(row[0])


def _grade(
    conn: psycopg.Connection[Any], user: int, check_turn: int, reply: str
) -> tuple[Ask, int]:
    """Queue the grade for ANSWER, apply `reply` to it; return the ask and its job id."""
    job_id = queue_check_grade(conn, user, check_turn, ANSWER)
    job = get_job(conn, job_id, user)
    assert job is not None
    ask = ask_from_job(job)
    apply_reply(conn, ask, parse_reply(reply, LINE_FIELDS[CHECK_GRADE]).lines)
    return ask, job_id


def _state(conn: psycopg.Connection[Any], user: int, concept: int) -> str:
    row = conn.execute(
        "SELECT state FROM study_known WHERE user_id = %s AND concept_id = %s", (user, concept)
    ).fetchone()
    return NEW_STATE if row is None else str(row[0])


def _count(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...]) -> int:
    row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


def _kata_turns_of_ask(conn: psycopg.Connection[Any], job_id: int) -> list[str]:
    rows = conn.execute(
        "SELECT text FROM study_turns WHERE ask_id = %s AND role = 'kata' AND ref_kind IS NULL "
        "ORDER BY id",
        (job_id,),
    ).fetchall()
    return [str(row[0]) for row in rows]


def test_correct_grade_stores_one_attempt_and_one_evidence_row_and_moves_new_to_learning(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    cell = seed_concept(conn, "Cell", alice)
    _, check_turn = _check_turn(conn, alice, cell)

    _grade(conn, alice, check_turn, f"GRADE|correct|{REASON}\n")

    assert _count(conn, "SELECT COUNT(*) FROM study_attempts WHERE user_id = %s", (alice,)) == 1
    assert (
        _count(
            conn,
            "SELECT COUNT(*) FROM study_known_history h JOIN study_attempts a ON a.id = h.attempt_id "
            "WHERE a.user_id = %s AND h.concept_id = %s",
            (alice, cell),
        )
        == 1
    )
    assert _state(conn, alice, cell) == "learning"


def test_wrong_grade_on_known_concept_keeps_known_and_opens_lower_question_on_the_check(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    cell = seed_concept(conn, "Cell", alice)
    record_mark(conn, alice, cell, KNOWN_STATE)
    _, check_turn = _check_turn(conn, alice, cell)

    _grade(conn, alice, check_turn, "GRADE|wrong|the wall is not that\n")

    assert _state(conn, alice, cell) == KNOWN_STATE
    assert (
        _count(
            conn,
            "SELECT COUNT(*) FROM study_lower_questions WHERE user_id = %s AND concept_id = %s "
            "AND status = 'open'",
            (alice, cell),
        )
        == 1
    )
    evidence = concept_record(conn, alice, cell).evidence
    assert any(row.asked == CHECK_QUESTION and row.answer == ANSWER for row in evidence)


@pytest.mark.parametrize(
    ("start", "verdict"),
    [
        pytest.param(NEW_STATE, "correct", id="new-correct-is-not-known"),
        pytest.param(NEW_STATE, "partial", id="new-partial-is-not-known"),
        pytest.param(NEW_STATE, "wrong", id="new-wrong-is-not-known"),
        pytest.param(KNOWN_STATE, "correct", id="known-correct-stays-known"),
        pytest.param(KNOWN_STATE, "partial", id="known-partial-stays-known"),
        pytest.param(KNOWN_STATE, "wrong", id="known-wrong-stays-known"),
    ],
)
def test_no_verdict_sets_known_or_lowers_the_concept(
    conn: psycopg.Connection[Any], start: str, verdict: str
) -> None:
    alice = _user(conn, "alice")
    cell = seed_concept(conn, "Cell", alice)
    if start == KNOWN_STATE:
        record_mark(conn, alice, cell, KNOWN_STATE)
    _, check_turn = _check_turn(conn, alice, cell)

    _grade(conn, alice, check_turn, f"GRADE|{verdict}|{REASON}\n")

    state = _state(conn, alice, cell)
    if start == KNOWN_STATE:
        assert state == KNOWN_STATE
    else:
        assert state != KNOWN_STATE


def test_applying_stores_one_kata_turn_with_verdict_reason_and_the_lowering_notice(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    cell = seed_concept(conn, "Cell", alice)
    record_mark(conn, alice, cell, KNOWN_STATE)
    _, check_turn = _check_turn(conn, alice, cell)

    _, job_id = _grade(conn, alice, check_turn, f"GRADE|wrong|{REASON}\n")

    turns = _kata_turns_of_ask(conn, job_id)
    assert len(turns) == 1
    assert "wrong" in turns[0]
    assert REASON in turns[0]
    assert "Kata will ask" in turns[0]


def test_applying_a_correct_grade_stores_no_lowering_notice(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    cell = seed_concept(conn, "Cell", alice)
    _, check_turn = _check_turn(conn, alice, cell)

    _, job_id = _grade(conn, alice, check_turn, f"GRADE|correct|{REASON}\n")

    turns = _kata_turns_of_ask(conn, job_id)
    assert len(turns) == 1
    assert "correct" in turns[0]
    assert REASON in turns[0]
    assert "Kata will ask" not in turns[0]


@pytest.mark.parametrize(
    "reply",
    [
        pytest.param("", id="no-grade-line"),
        pytest.param("GRADE|maybe|not sure\n", id="unlisted-verdict"),
        pytest.param("REPLY|the answer is fine\n", id="other-line-only"),
    ],
)
def test_reply_without_a_listed_grade_writes_nothing(
    conn: psycopg.Connection[Any], reply: str
) -> None:
    alice = _user(conn, "alice")
    cell = seed_concept(conn, "Cell", alice)
    _, check_turn = _check_turn(conn, alice, cell)

    _, job_id = _grade(conn, alice, check_turn, reply)

    assert _count(conn, "SELECT COUNT(*) FROM study_attempts WHERE user_id = %s", (alice,)) == 0
    assert _state(conn, alice, cell) == NEW_STATE
    assert _kata_turns_of_ask(conn, job_id) == []
