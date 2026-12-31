"""Read the evidence of a concept, list open lower questions and answer them, against a migrated Postgres."""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.storage.concept_merges import record_merge, undo_merge
from kata_core.storage.concepts import create_concept
from kata_core.storage.learning_record import (
    Evidence,
    record_evidence,
)
from kata_core.storage.lower_questions import (
    LowerQuestionClosedError,
    answer_question,
    concept_record,
    open_questions,
)
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.scratch_db import ScratchDatabase


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _concept(conn: psycopg.Connection[Any], label: str) -> int:
    topic = ensure_topic(conn, ensure_category(conn, "lower-question-tests"), "networking")
    return create_concept(conn, topic, label)


def _at(minute: int) -> datetime:
    return datetime(2026, 1, 1, 12, minute, tzinfo=UTC)


def _attempt(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int, asked: str, answer: str
) -> int:
    row = conn.execute(
        "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, asked, answer, verdict, grader) "
        "VALUES (%s, %s, 'quiz', 'recall', %s, %s, 'wrong', 'exact') RETURNING id",
        (user_id, concept_id, asked, answer),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _seed_known(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> None:
    record_evidence(
        conn,
        user_id,
        concept_id,
        Evidence(
            kind="study_quiz", outcome="correct", state="known", confidence="built", at=_at(0)
        ),
    )


def _ask_lower(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int, minute: int, detail: str = ""
) -> int:
    """Record a failed answer that asks to lower a Known concept. Return the open question id."""
    attempt = _attempt(conn, user_id, concept_id, "What does TCP guarantee?", "order only")
    recorded = record_evidence(
        conn,
        user_id,
        concept_id,
        Evidence(
            kind="study_quiz",
            outcome="wrong",
            asks_lower=True,
            attempt_id=attempt,
            detail=detail,
            at=_at(minute),
        ),
    )
    assert recorded.question_id is not None
    return recorded.question_id


def _history_count(conn: psycopg.Connection[Any], user_id: int) -> int:
    row = conn.execute(
        "SELECT count(*) FROM study_known_history WHERE user_id = %s", (user_id,)
    ).fetchone()
    assert row is not None
    return int(row[0])


def _state(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> tuple[Any, ...] | None:
    return conn.execute(
        "SELECT state, confidence, source FROM study_known WHERE user_id = %s AND concept_id = %s",
        (user_id, concept_id),
    ).fetchone()


def _question_status(conn: psycopg.Connection[Any], question_id: int) -> tuple[str, bool]:
    """The stored status of a lower question and whether its answered_at is set."""
    row = conn.execute(
        "SELECT status, answered_at IS NOT NULL FROM study_lower_questions WHERE id = %s",
        (question_id,),
    ).fetchone()
    assert row is not None
    return str(row[0]), bool(row[1])


def test_concept_record_returns_label_state_and_source_of_known_concept(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)

    record = concept_record(conn, alice, concept)

    assert (record.label, record.state, record.confidence, record.source) == (
        "TCP handshake",
        "known",
        "built",
        "evidence",
    )
    assert record.updated_at is not None


def test_concept_record_state_is_new_without_row(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "UDP")

    record = concept_record(conn, alice, concept)

    assert record.state == "new"
    assert (record.confidence, record.source, record.updated_at) == (None, None, None)
    assert record.evidence == []


def test_concept_record_lists_evidence_newest_first_up_to_limit(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "DNS")
    for minute, outcome in [(1, "wrong"), (2, "partial"), (3, "correct")]:
        record_evidence(
            conn,
            alice,
            concept,
            Evidence(kind="study_quiz", outcome=outcome, at=_at(minute), detail=f"m{minute}"),
        )

    record = concept_record(conn, alice, concept, limit=2)

    assert [row.detail for row in record.evidence] == ["m3", "m2"]
    assert [row.outcome for row in record.evidence] == ["correct", "partial"]


def test_concept_record_reads_asked_and_answer_from_linked_attempt(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "ARP")
    attempt = _attempt(conn, alice, concept, "What is ARP?", "a routing protocol")
    record_evidence(
        conn,
        alice,
        concept,
        Evidence(kind="study_quiz", outcome="wrong", attempt_id=attempt, at=_at(1)),
    )
    record_evidence(
        conn,
        alice,
        concept,
        Evidence(kind="mark", outcome="set", state="learning", at=_at(2)),
    )

    newest, linked = concept_record(conn, alice, concept).evidence

    assert newest.asked == ""
    assert newest.answer == ""
    assert (newest.from_state, newest.to_state) == (None, "learning")
    assert (linked.asked, linked.answer, linked.kind, linked.outcome) == (
        "What is ARP?",
        "a routing protocol",
        "study_quiz",
        "wrong",
    )


def test_concept_record_includes_evidence_of_merged_concepts(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "IP address")
    merged = _concept(conn, "IPv4 address")
    record_evidence(
        conn,
        alice,
        merged,
        Evidence(kind="study_quiz", outcome="correct", at=_at(1), detail="from merged"),
    )
    merge_id = record_merge(conn, alice, canonical, merged, 0.95)

    merged_in = concept_record(conn, alice, canonical)
    assert [row.detail for row in merged_in.evidence] == ["from merged"]

    undo_merge(conn, alice, merge_id)
    separated = concept_record(conn, alice, canonical)
    assert separated.evidence == []


def test_open_question_lists_when_only_merged_concept_holds_known(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "IP address")
    merged = _concept(conn, "IPv4 address")
    _seed_known(conn, alice, merged)
    record_merge(conn, alice, canonical, merged, 0.95)
    question = _ask_lower(conn, alice, canonical, minute=5)

    assert [row.id for row in open_questions(conn, alice)] == [question]
    recorded = answer_question(conn, alice, question, lower=False)
    assert recorded.question_id == question


def test_undo_merge_keeps_question_when_another_merged_concept_holds_known(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "IP address")
    first = _concept(conn, "IPv4 address")
    second = _concept(conn, "IPv6 address")
    _seed_known(conn, alice, second)
    first_merge = record_merge(conn, alice, canonical, first, 0.95)
    record_merge(conn, alice, canonical, second, 0.95)
    question = _ask_lower(conn, alice, canonical, minute=5)

    undo_merge(conn, alice, first_merge)

    assert _question_status(conn, question) == ("open", False)
    assert [row.id for row in open_questions(conn, alice)] == [question]


def test_undo_merge_keeps_question_when_canonical_stays_known(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "IP address")
    merged = _concept(conn, "IPv4 address")
    _seed_known(conn, alice, canonical)
    merge_id = record_merge(conn, alice, canonical, merged, 0.95)
    question = _ask_lower(conn, alice, canonical, minute=5)

    undo_merge(conn, alice, merge_id)

    assert [row.id for row in open_questions(conn, alice)] == [question]


def test_open_questions_lists_oldest_first_with_the_failed_answer(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    first = _concept(conn, "Subnet mask")
    second = _concept(conn, "Gateway")
    _seed_known(conn, alice, first)
    _seed_known(conn, alice, second)
    _ask_lower(conn, alice, second, minute=5, detail="second")
    first_question = _ask_lower(conn, alice, first, minute=6, detail="first")

    questions = open_questions(conn, alice)

    assert [question.label for question in questions] == ["Gateway", "Subnet mask"]
    opened = questions[1]
    assert opened.id == first_question
    assert (opened.concept_id, opened.kind, opened.outcome, opened.detail) == (
        first,
        "study_quiz",
        "wrong",
        "first",
    )
    assert (opened.asked, opened.answer, opened.time) == (
        "What does TCP guarantee?",
        "order only",
        _at(6),
    )


def test_answer_lower_true_sets_learning_keeps_confidence_and_writes_history(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "Routing table")
    _seed_known(conn, alice, concept)
    question = _ask_lower(conn, alice, concept, minute=1)

    answer_question(conn, alice, question, lower=True)

    assert _state(conn, alice, concept) == ("learning", "built", "user")
    history = conn.execute(
        "SELECT kind, outcome, from_state, to_state FROM study_known_history "
        "WHERE user_id = %s AND outcome = 'lowered'",
        (alice,),
    ).fetchall()
    assert history == [("lower_answer", "lowered", "known", "learning")]
    status = conn.execute(
        "SELECT status, answered_at IS NOT NULL FROM study_lower_questions WHERE id = %s",
        (question,),
    ).fetchone()
    assert status == ("lowered", True)


def test_answer_lower_false_keeps_known_with_user_source(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "Port 443")
    _seed_known(conn, alice, concept)
    question = _ask_lower(conn, alice, concept, minute=1)

    answer_question(conn, alice, question, lower=False)

    assert _state(conn, alice, concept) == ("known", "built", "user")
    outcomes = conn.execute(
        "SELECT kind, outcome, to_state FROM study_known_history "
        "WHERE user_id = %s AND kind = 'lower_answer'",
        (alice,),
    ).fetchall()
    assert outcomes == [("lower_answer", "kept", "known")]


def test_answer_twice_raises_closed_error_and_changes_nothing(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "Latency")
    _seed_known(conn, alice, concept)
    question = _ask_lower(conn, alice, concept, minute=1)
    answer_question(conn, alice, question, lower=True)
    before_state = _state(conn, alice, concept)
    before_history = _history_count(conn, alice)

    with pytest.raises(LowerQuestionClosedError):
        answer_question(conn, alice, question, lower=False)

    assert _state(conn, alice, concept) == before_state
    assert _history_count(conn, alice) == before_history


LOCK_WAIT_SECONDS = 10.0
LOCK_POLL_SECONDS = 0.01


def _wait_for_advisory_lock_wait(conn: psycopg.Connection[Any]) -> None:
    """Poll until another session waits on an advisory lock. Raise AssertionError after the bound."""
    deadline = time.monotonic() + LOCK_WAIT_SECONDS
    while time.monotonic() < deadline:
        row = conn.execute(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"
        ).fetchone()
        if row is not None and int(row[0]) > 0:
            return
        time.sleep(LOCK_POLL_SECONDS)
    raise AssertionError(f"no session waited on the lock within {LOCK_WAIT_SECONDS} seconds")


def test_two_answers_at_once_one_succeeds_and_the_other_raises_closed(db: ScratchDatabase) -> None:
    errors: list[BaseException] = []
    with db.connect() as first, db.connect() as second:
        alice = _user(first, "alice")
        concept = _concept(first, "Latency")
        _seed_known(first, alice, concept)
        question = _ask_lower(first, alice, concept, minute=1)
        first.commit()

        def answer_second() -> None:
            try:
                answer_question(second, alice, question, lower=False)
            except LowerQuestionClosedError as err:
                errors.append(err)

        waiter = threading.Thread(target=answer_second)
        with first.transaction():
            answer_question(first, alice, question, lower=True)
            waiter.start()
            _wait_for_advisory_lock_wait(first)
        waiter.join(timeout=LOCK_WAIT_SECONDS)

        assert not waiter.is_alive()
        assert len(errors) == 1
        lower_answers = first.execute(
            "SELECT count(*) FROM study_known_history WHERE user_id = %s AND kind = 'lower_answer'",
            (alice,),
        ).fetchone()
        assert lower_answers == (1,)


def test_answer_another_users_question_raises_lookup_error(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    concept = _concept(conn, "Firewall")
    _seed_known(conn, alice, concept)
    question = _ask_lower(conn, alice, concept, minute=1)
    before_state = _state(conn, alice, concept)

    with pytest.raises(LookupError):
        answer_question(conn, bob, question, lower=True)

    assert _state(conn, alice, concept) == before_state
    status = conn.execute(
        "SELECT status FROM study_lower_questions WHERE id = %s", (question,)
    ).fetchone()
    assert status == ("open",)
