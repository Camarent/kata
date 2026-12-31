"""The one learning record: study_known state, study_known_history evidence and lower questions.

Every writer of a concept's state goes through this module. A write lands on the canonical concept
of the merge graph, under the per-user advisory lock every writer takes (LOCK_KEY_PREFIX and
LOCK_KEY_SEED), so writers never race. Evidence raises a state, never lowers one, except
`may_lower` on a Learning row that a trainer set. Asking whether to lower a Known concept opens a
question instead of lowering.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from kata_core.storage.canonical import canonical_of

KINDS = frozenset(
    {
        "mark",
        "source_quiz",
        "study_quiz",
        "explain_back",
        "course",
        "exam",
        "project",
        "cold_test",
        "calibration",
        "transcript",
        "lower_answer",
    }
)
OUTCOMES = frozenset(
    {"correct", "partial", "wrong", "skipped", "set", "cleared", "kept", "lowered"}
)
STATE_RANK: dict[str, int] = {"new": 0, "learning": 1, "known": 2}
CONFIDENCE_RANK: dict[str, int] = {"provisional": 0, "confirmed": 1, "built": 2}
CONFIDENCES = frozenset(CONFIDENCE_RANK)
SOURCES = frozenset({"user", "trainer", "evidence"})
NEW_STATE = "new"
LEARNING_STATE = "learning"
KNOWN_STATE = "known"
TRAINER_SOURCE = "trainer"
EVIDENCE_SOURCE = "evidence"
USER_SOURCE = "user"
USER_BASIS = "user"
DEFAULT_CONFIDENCE = "provisional"
# Confidence a user mark sets. The mark kind and the user source carry the meaning.
USER_MARK_CONFIDENCE = "confirmed"
MARK_KIND = "mark"
# Evidence kind of an exam result or an exam-mode answer; the outcome says right or wrong.
EXAM_KIND = "exam"
EXAM_CORRECT_OUTCOME = "correct"
EXAM_WRONG_OUTCOME = "wrong"
LOWER_ANSWER_KIND = "lower_answer"
SET_OUTCOME = "set"
CLEARED_OUTCOME = "cleared"
KEPT_OUTCOME = "kept"
LOWERED_OUTCOME = "lowered"
OPEN_STATUS = "open"
CLOSED_STATUS = "closed"
# Same key as study.known's LOCK_KEY_PREFIX users: one lock per user for every writer.
LOCK_KEY_PREFIX = "study_known:"
LOCK_KEY_SEED = 0


@dataclass(frozen=True, slots=True)
class Evidence:
    """One piece of evidence about a concept. `state` is the state the evidence supports, if any."""

    kind: str
    outcome: str
    state: str | None = None
    confidence: str | None = None
    basis: str | None = None
    source: str = "evidence"
    detail: str = ""
    attempt_id: int | None = None
    at: datetime | None = None
    asks_lower: bool = False
    may_lower: bool = False


@dataclass(frozen=True, slots=True)
class Recorded:
    """What a write left: the state now held (None when no row), whether anything changed, and the
    lower question it opened, answered or closed (None when there is none)."""

    state: str | None
    changed: bool
    question_id: int | None


@dataclass(frozen=True, slots=True)
class _Row:
    state: str
    confidence: str
    source: str
    evidence: str


def _key(row: _Row | None) -> tuple[str, str, str] | None:
    """The part of a row that counts as a change: state, confidence and source."""
    return None if row is None else (row.state, row.confidence, row.source)


def _check_evidence(evidence: Evidence) -> None:
    if evidence.kind not in KINDS:
        raise ValueError(f"unknown evidence kind {evidence.kind!r}")
    if evidence.outcome not in OUTCOMES:
        raise ValueError(f"unknown evidence outcome {evidence.outcome!r}")
    if evidence.state is not None and evidence.state not in STATE_RANK:
        raise ValueError(f"unknown learning state {evidence.state!r}")
    if evidence.confidence is not None and evidence.confidence not in CONFIDENCES:
        raise ValueError(f"unknown learning confidence {evidence.confidence!r}")
    if evidence.source not in SOURCES:
        raise ValueError(f"unknown learning source {evidence.source!r}")


def lock_user(conn: psycopg.Connection[Any], user_id: int) -> None:
    """Take the per-user advisory lock of the learning record (same key as study.known.set_known).

    Every writer that also takes row locks must take this lock first, so all writers share one order.
    """
    conn.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended(%s, %s))",
        (f"{LOCK_KEY_PREFIX}{user_id}", LOCK_KEY_SEED),
    )


def _merge_group(conn: psycopg.Connection[Any], user_id: int, canonical: int) -> list[int]:
    """The canonical concept and the concepts merged into it by active merges."""
    rows = conn.execute(
        "SELECT %s::bigint UNION SELECT merged_id FROM concept_merges "
        "WHERE user_id = %s AND canonical_id = %s AND undone_at IS NULL",
        (canonical, user_id, canonical),
    ).fetchall()
    return [int(row[0]) for row in rows]


def _stored(conn: psycopg.Connection[Any], user_id: int, canonical: int) -> _Row | None:
    """The state concept_state shows for the canonical concept: every decision starts from it."""
    row = conn.execute(
        "SELECT state, confidence, source, evidence FROM concept_state "
        "WHERE user_id = %s AND concept_id = %s",
        (user_id, canonical),
    ).fetchone()
    if row is None:
        return None
    return _Row(str(row[0]), str(row[1]), str(row[2]), str(row[3]))


def _upsert(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    row: _Row,
    basis: str | None,
) -> None:
    conn.execute(
        "INSERT INTO study_known (user_id, concept_id, state, confidence, source, evidence, basis, updated_at) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, now()) "
        "ON CONFLICT (user_id, concept_id) DO UPDATE SET state = EXCLUDED.state, "
        "confidence = EXCLUDED.confidence, source = EXCLUDED.source, evidence = EXCLUDED.evidence, "
        "basis = COALESCE(EXCLUDED.basis, study_known.basis), updated_at = now()",
        (user_id, concept_id, row.state, row.confidence, row.source, row.evidence, basis),
    )


def _write_history(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    event: Evidence,
    from_row: _Row | None,
    to_row: _Row | None,
) -> int:
    """Write one history row for `event`. `from_row` and `to_row` are None when nothing changed."""
    row = conn.execute(
        "INSERT INTO study_known_history (user_id, concept_id, from_state, to_state, from_confidence, "
        "to_confidence, reason, kind, outcome, detail, attempt_id, at) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, COALESCE(%s, now())) RETURNING id",
        (
            user_id,
            concept_id,
            None if from_row is None else from_row.state,
            None if to_row is None else to_row.state,
            None if from_row is None else from_row.confidence,
            None if to_row is None else to_row.confidence,
            event.kind,
            event.kind,
            event.outcome,
            event.detail,
            event.attempt_id,
            event.at,
        ),
    ).fetchone()
    if row is None:
        raise RuntimeError("_write_history: INSERT ... RETURNING id returned no row")
    return int(row[0])


def _open_question(
    conn: psycopg.Connection[Any], user_id: int, canonical: int, group: list[int], history_id: int
) -> int:
    """Return the open lower question of the group, opening one on the canonical concept when none is open."""
    row = conn.execute(
        "SELECT id FROM study_lower_questions WHERE user_id = %s AND concept_id = ANY(%s) AND status = %s",
        (user_id, group, OPEN_STATUS),
    ).fetchone()
    if row is None:
        row = conn.execute(
            "INSERT INTO study_lower_questions (user_id, concept_id, history_id) "
            "VALUES (%s, %s, %s) RETURNING id",
            (user_id, canonical, history_id),
        ).fetchone()
    if row is None:
        raise RuntimeError("_open_question: INSERT ... RETURNING id returned no row")
    return int(row[0])


def _raise_state(stored: _Row | None, evidence: Evidence) -> _Row | None:
    """Apply the evidence's state when it is higher than the stored one. A lower state is ignored.

    An equal state keeps its row, but the confidence rises when the evidence ranks higher: a passed
    check on a provisional Known row makes it built. A lower confidence never applies.
    """
    if evidence.state is None:
        return stored
    if stored is None:
        confidence = evidence.confidence or DEFAULT_CONFIDENCE
        return _Row(evidence.state, confidence, evidence.source, evidence.detail)
    if STATE_RANK[evidence.state] > STATE_RANK[stored.state]:
        confidence = evidence.confidence or stored.confidence
        return _Row(evidence.state, confidence, evidence.source, evidence.detail)
    if (
        evidence.state == stored.state
        and evidence.confidence is not None
        and CONFIDENCE_RANK[evidence.confidence] > CONFIDENCE_RANK[stored.confidence]
    ):
        return _Row(stored.state, evidence.confidence, stored.source, stored.evidence)
    return stored


def _lower_group_trainer_learning(
    conn: psycopg.Connection[Any], user_id: int, group: list[int], event: Evidence
) -> None:
    """Lower every trainer Learning row of the group to New, so no merged row keeps showing learning.

    Writes one history row per lowered row, on that row's concept, as clear_mark does.
    """
    rows = conn.execute(
        "UPDATE study_known SET state = %s, updated_at = now() "
        "WHERE user_id = %s AND concept_id = ANY(%s) AND state = %s AND source = %s "
        "RETURNING concept_id, confidence, source, evidence",
        (NEW_STATE, user_id, group, LEARNING_STATE, TRAINER_SOURCE),
    ).fetchall()
    for row in rows:
        confidence, source, detail = str(row[1]), str(row[2]), str(row[3])
        _write_history(
            conn,
            user_id,
            int(row[0]),
            event,
            _Row(LEARNING_STATE, confidence, source, detail),
            _Row(NEW_STATE, confidence, source, detail),
        )


def _lower_trainer_learning(
    stored: _Row | None, raised: _Row | None, evidence: Evidence
) -> _Row | None:
    """Lower Learning to New when `may_lower` is set and the stored row is a trainer's Learning.

    The check reads the stored row, not the row after the raise: evidence that does not come from a
    trainer never lowers. Never lowers Known.
    """
    if (
        evidence.may_lower
        and stored is not None
        and stored.state == LEARNING_STATE
        and stored.source == TRAINER_SOURCE
        and raised is not None
        and raised.state == LEARNING_STATE
    ):
        return _Row(NEW_STATE, raised.confidence, raised.source, evidence.detail)
    return raised


def record_evidence(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    evidence: Evidence,
) -> Recorded:
    """Record `evidence` about `concept_id` for `user_id`: one history row, and the state if it rises.

    The write goes to the canonical concept. A state change writes the study_known row; a state that
    does not rise, or no state, changes nothing and writes only the history row (from and to NULL).
    When `asks_lower` is set and the concept is Known, nothing is lowered: the one open lower question
    of the concept is opened, or reused, and points at this history row. Raises ValueError on an
    unknown kind, outcome, state, confidence or source before any write.
    """
    _check_evidence(evidence)
    with conn.transaction():
        lock_user(conn, user_id)
        canonical = canonical_of(conn, user_id, concept_id)
        group = _merge_group(conn, user_id, canonical)
        stored = _stored(conn, user_id, canonical)
        after = _lower_trainer_learning(stored, _raise_state(stored, evidence), evidence)
        changed = _key(after) != _key(stored)
        if changed and after is not None:
            _upsert(conn, user_id, canonical, after, evidence.basis)
        if evidence.may_lower and after is not None and after.state == NEW_STATE:
            _lower_group_trainer_learning(conn, user_id, group, evidence)
        history_id = _write_history(
            conn,
            user_id,
            canonical,
            evidence,
            stored if changed else None,
            after if changed else None,
        )
        question_id = None
        if evidence.asks_lower and stored is not None and stored.state == KNOWN_STATE:
            question_id = _open_question(conn, user_id, canonical, group, history_id)
        return Recorded(
            state=None if after is None else after.state,
            changed=changed,
            question_id=question_id,
        )


def _mark_confidence(stored: _Row | None, state: str) -> str:
    """The confidence a mark sets. A mark of the state the group already holds keeps a higher one."""
    if (
        stored is not None
        and stored.state == state
        and CONFIDENCE_RANK[stored.confidence] > CONFIDENCE_RANK[USER_MARK_CONFIDENCE]
    ):
        return stored.confidence
    return USER_MARK_CONFIDENCE


def record_mark(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    state: str,
    *,
    note: str = "",
) -> Recorded:
    """Set the state of `concept_id` for `user_id` exactly, up or down, as a user mark.

    The row gets source user and the note as evidence, and `updated_at` moves on every mark. An open
    lower question is settled: kept when the mark is Known, else lowered. Raises ValueError on an
    unknown state before any write.
    """
    if state not in STATE_RANK:
        raise ValueError(f"unknown learning state {state!r}")
    mark = Evidence(
        kind=MARK_KIND, outcome=SET_OUTCOME, state=state, source=USER_SOURCE, detail=note
    )
    with conn.transaction():
        lock_user(conn, user_id)
        canonical = canonical_of(conn, user_id, concept_id)
        group = _merge_group(conn, user_id, canonical)
        stored = _stored(conn, user_id, canonical)
        new = _Row(state, _mark_confidence(stored, state), USER_SOURCE, note)
        changed = _key(new) != _key(stored)
        _upsert(conn, user_id, canonical, new, USER_BASIS)
        _write_history(
            conn,
            user_id,
            canonical,
            mark,
            stored if changed else None,
            new if changed else None,
        )
        outcome = KEPT_OUTCOME if state == KNOWN_STATE else LOWERED_OUTCOME
        settled = conn.execute(
            "UPDATE study_lower_questions SET status = %s, answered_at = now() "
            "WHERE user_id = %s AND concept_id = ANY(%s) AND status = %s RETURNING id",
            (outcome, user_id, group, OPEN_STATUS),
        ).fetchone()
        return Recorded(
            state=state,
            changed=changed,
            question_id=None if settled is None else int(settled[0]),
        )


def clear_mark(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> bool:
    """Remove the state row of `concept_id` for `user_id`. True when a row existed.

    The history keeps the removed state as from_state, with to_state NULL, and an open lower
    question is closed. Without a row nothing is written and False is returned.
    """
    with conn.transaction():
        lock_user(conn, user_id)
        canonical = canonical_of(conn, user_id, concept_id)
        group = _merge_group(conn, user_id, canonical)
        rows = conn.execute(
            "SELECT concept_id, state, confidence, source, evidence FROM study_known "
            "WHERE user_id = %s AND concept_id = ANY(%s) ORDER BY concept_id",
            (user_id, group),
        ).fetchall()
        if not rows:
            return False
        conn.execute(
            "DELETE FROM study_known WHERE user_id = %s AND concept_id = ANY(%s)",
            (user_id, group),
        )
        for row in rows:
            _write_history(
                conn,
                user_id,
                int(row[0]),
                Evidence(kind=MARK_KIND, outcome=CLEARED_OUTCOME),
                _Row(str(row[1]), str(row[2]), str(row[3]), str(row[4])),
                None,
            )
        conn.execute(
            "UPDATE study_lower_questions SET status = %s, answered_at = now() "
            "WHERE user_id = %s AND concept_id = ANY(%s) AND status = %s",
            (CLOSED_STATUS, user_id, group, OPEN_STATUS),
        )
        return True


class LowerQuestionClosedError(RuntimeError):
    """Raised when an answer targets a lower question that is no longer open. Nothing is written."""


def settle_lower_question(
    conn: psycopg.Connection[Any],
    user_id: int,
    question_id: int,
    *,
    lower: bool,
) -> Recorded:
    """Answer the open lower question `question_id` of `user_id`.

    `lower` True sets the concept to Learning, keeping its confidence, with source user. `lower`
    False keeps it Known with source user. Both write one lower_answer history row and close the
    question. Raises LookupError when the question does not exist for `user_id`, and
    LowerQuestionClosedError when it is not open: then nothing is written, so a repeated or
    concurrent answer has one effect.
    """
    with conn.transaction():
        lock_user(conn, user_id)
        question = conn.execute(
            "SELECT concept_id, status FROM study_lower_questions WHERE id = %s AND user_id = %s",
            (question_id, user_id),
        ).fetchone()
        if question is None:
            raise LookupError(f"lower question {question_id} not found for user {user_id}")
        status = str(question[1])
        if status != OPEN_STATUS:
            raise LowerQuestionClosedError(
                f"lower question {question_id} is {status}, not open; answer ignored"
            )
        canonical = canonical_of(conn, user_id, int(question[0]))
        group = _merge_group(conn, user_id, canonical)
        stored = _stored(conn, user_id, canonical)
        if stored is None:
            raise RuntimeError(f"open lower question {question_id} has no learning row")
        if lower:
            after = _Row(LEARNING_STATE, stored.confidence, USER_SOURCE, stored.evidence)
            outcome = LOWERED_OUTCOME
        else:
            after = _Row(KNOWN_STATE, stored.confidence, USER_SOURCE, stored.evidence)
            outcome = KEPT_OUTCOME
        changed = _key(after) != _key(stored)
        if changed:
            _upsert(conn, user_id, canonical, after, USER_BASIS)
        _write_history(
            conn,
            user_id,
            canonical,
            Evidence(kind=LOWER_ANSWER_KIND, outcome=outcome, source=USER_SOURCE),
            stored if changed else None,
            after if changed else None,
        )
        conn.execute(
            "UPDATE study_lower_questions SET status = %s, answered_at = now() "
            "WHERE user_id = %s AND concept_id = ANY(%s) AND status = %s",
            (outcome, user_id, group, OPEN_STATUS),
        )
        return Recorded(state=after.state, changed=changed, question_id=question_id)


def delete_learning_record(conn: psycopg.Connection[Any], user_id: int) -> None:
    """Delete the state rows, history and lower questions of `user_id`. Other users are untouched."""
    conn.execute("DELETE FROM study_lower_questions WHERE user_id = %s", (user_id,))
    conn.execute("DELETE FROM study_known_history WHERE user_id = %s", (user_id,))
    conn.execute("DELETE FROM study_known WHERE user_id = %s", (user_id,))
