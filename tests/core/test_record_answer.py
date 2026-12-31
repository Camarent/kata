"""Record one answer: the attempt row, the evidence that names it and the state it leaves, against a migrated Postgres."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any, cast

import psycopg
import pytest
from kata_core.storage.concepts import create_concept
from kata_core.storage.learning_record import KNOWN_STATE, NEW_STATE, record_mark
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.study.answers import record_answer
from kata_core.study.attempts import NewAttempt
from kata_core.study.scheduler import Verdict
from support.scratch_db import ScratchDatabase

LEARNING = "learning"
AT = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _concept(conn: psycopg.Connection[Any], label: str) -> int:
    topic = ensure_topic(conn, ensure_category(conn, "record-answer-tests"), "networking")
    return create_concept(conn, topic, label)


def _attempt(user_id: int, concept_id: int, verdict: str) -> NewAttempt:
    return NewAttempt(
        user_id=user_id,
        mode="source_quiz",
        qtype="choice",
        verdict=cast(Verdict, verdict),
        grader="exact",
        at=AT,
        concept_id=concept_id,
        asked="What does TCP guarantee?",
        answer="order only",
    )


def _state(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str | None:
    row = conn.execute(
        "SELECT state FROM study_known WHERE user_id = %s AND concept_id = %s",
        (user_id, concept_id),
    ).fetchone()
    return None if row is None else str(row[0])


def _count(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...]) -> int:
    row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


@pytest.mark.parametrize(
    ("verdict", "expected_state"),
    [
        pytest.param("correct", LEARNING, id="correct-moves-new-to-learning"),
        pytest.param("partial", NEW_STATE, id="partial-moves-nothing"),
        pytest.param("wrong", NEW_STATE, id="wrong-moves-nothing"),
        pytest.param("skipped", NEW_STATE, id="skipped-moves-nothing"),
    ],
)
def test_record_answer_stores_one_attempt_and_one_history_row_for_each_verdict(
    conn: psycopg.Connection[Any], verdict: str, expected_state: str
) -> None:
    user_id = _user(conn, "ana")
    concept_id = _concept(conn, "tcp-" + verdict)

    recorded = record_answer(
        conn,
        _attempt(user_id, concept_id, verdict),
        "source_quiz",
        state=LEARNING,
        confidence="provisional",
        basis="quiz",
    )

    assert recorded.state == expected_state
    assert _count(conn, "SELECT COUNT(*) FROM study_attempts WHERE user_id = %s", (user_id,)) == 1
    assert (
        _count(
            conn,
            "SELECT COUNT(*) FROM study_known_history WHERE attempt_id = %s AND concept_id = %s",
            (recorded.attempt_id, concept_id),
        )
        == 1
    )
    assert _state(conn, user_id, concept_id) == (None if expected_state == NEW_STATE else LEARNING)


def test_wrong_answer_on_known_concept_keeps_known_and_opens_question_with_the_attempt_text(
    conn: psycopg.Connection[Any],
) -> None:
    user_id = _user(conn, "ana")
    concept_id = _concept(conn, "tcp-known")
    record_mark(conn, user_id, concept_id, KNOWN_STATE)

    recorded = record_answer(conn, _attempt(user_id, concept_id, "wrong"), "source_quiz")

    assert recorded.state == KNOWN_STATE
    assert recorded.question_id is not None
    assert _state(conn, user_id, concept_id) == KNOWN_STATE
    row = conn.execute(
        "SELECT a.asked, a.answer FROM study_lower_questions q "
        "JOIN study_known_history h ON h.id = q.history_id "
        "JOIN study_attempts a ON a.id = h.attempt_id "
        "WHERE q.user_id = %s AND q.concept_id = %s AND q.status = 'open'",
        (user_id, concept_id),
    ).fetchone()
    assert row == ("What does TCP guarantee?", "order only")


def test_wrong_answer_does_not_ask_lower_when_the_caller_turns_it_off(
    conn: psycopg.Connection[Any],
) -> None:
    user_id = _user(conn, "ana")
    concept_id = _concept(conn, "tcp-known-off")
    record_mark(conn, user_id, concept_id, KNOWN_STATE)

    recorded = record_answer(
        conn, _attempt(user_id, concept_id, "wrong"), "source_quiz", asks_lower=False
    )

    assert recorded.question_id is None
    assert _state(conn, user_id, concept_id) == KNOWN_STATE


def test_failed_evidence_write_leaves_no_attempt_row(conn: psycopg.Connection[Any]) -> None:
    user_id = _user(conn, "ana")
    concept_id = _concept(conn, "tcp-rollback")

    with pytest.raises(ValueError, match="unknown evidence kind"):
        record_answer(conn, _attempt(user_id, concept_id, "correct"), "no_such_kind")

    assert _count(conn, "SELECT COUNT(*) FROM study_attempts WHERE user_id = %s", (user_id,)) == 0
    assert _state(conn, user_id, concept_id) is None
