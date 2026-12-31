"""Read the evidence of a concept and answer its open lower questions.

`concept_record` and `open_questions` query the learning tables directly. `settle_lower_question`
writes the answer in one transaction, and `answer_question`, on a keep, also resets the contrary
count through `knowledge.store.reset_contrary_count`.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from kata_core.knowledge.store import reset_contrary_count
from kata_core.storage.canonical import canonical_of
from kata_core.storage.learning_record import (
    Evidence,
    KEPT_OUTCOME,
    KNOWN_STATE,
    LEARNING_STATE,
    LOWER_ANSWER_KIND,
    LOWERED_OUTCOME,
    OPEN_STATUS,
    USER_BASIS,
    USER_SOURCE,
    Recorded,
    QUESTION_CONCEPT_KNOWN_SQL,
    Row,
    lock_user,
    merge_group,
    row_key,
    stored_row,
    upsert_row,
    write_history,
)

DEFAULT_EVIDENCE_LIMIT = 50
NEW_STATE = "new"


@dataclass(frozen=True, slots=True)
class EvidenceRow:
    """One history row of a concept. `asked` and `answer` are empty without a linked attempt."""

    id: int
    kind: str
    outcome: str
    detail: str
    asked: str
    answer: str
    from_state: str | None
    to_state: str | None
    time: datetime


@dataclass(frozen=True, slots=True)
class ConceptRecord:
    """A concept's state as the user sees it, with its evidence newest first.

    `confidence`, `source` and `updated_at` are None when the concept has no state row.
    """

    label: str
    state: str
    confidence: str | None
    source: str | None
    updated_at: datetime | None
    evidence: list[EvidenceRow]


@dataclass(frozen=True, slots=True)
class OpenQuestion:
    """An open lower question with the failed answer that opened it."""

    id: int
    concept_id: int
    label: str
    kind: str
    outcome: str
    detail: str
    asked: str
    answer: str
    time: datetime


def concept_record(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    *,
    limit: int = DEFAULT_EVIDENCE_LIMIT,
) -> ConceptRecord:
    """Return the record of `concept_id` for `user_id`, resolved to its canonical concept.

    The evidence covers the canonical concept and the concepts merged into it by active merges.
    Raises LookupError when the concept does not exist.
    """
    canonical = canonical_of(conn, user_id, concept_id)
    label_row = conn.execute("SELECT label FROM concepts WHERE id = %s", (canonical,)).fetchone()
    if label_row is None:
        raise LookupError(f"concept {concept_id} does not exist")
    state_row = conn.execute(
        "SELECT state, confidence, source, updated_at FROM concept_state "
        "WHERE user_id = %s AND concept_id = %s",
        (user_id, canonical),
    ).fetchone()
    evidence_rows = conn.execute(
        "SELECT h.id, h.kind, h.outcome, h.detail, COALESCE(a.asked, ''), COALESCE(a.answer, ''), "
        "h.from_state, h.to_state, h.at "
        "FROM study_known_history h LEFT JOIN study_attempts a ON a.id = h.attempt_id "
        "WHERE h.user_id = %s AND h.concept_id IN ("
        "  SELECT %s::bigint UNION "
        "  SELECT merged_id FROM concept_merges "
        "  WHERE user_id = %s AND canonical_id = %s AND undone_at IS NULL"
        ") ORDER BY h.at DESC, h.id DESC LIMIT %s",
        (user_id, canonical, user_id, canonical, limit),
    ).fetchall()
    evidence = [
        EvidenceRow(
            id=int(row[0]),
            kind=str(row[1]),
            outcome=str(row[2]),
            detail=str(row[3]),
            asked=str(row[4]),
            answer=str(row[5]),
            from_state=None if row[6] is None else str(row[6]),
            to_state=None if row[7] is None else str(row[7]),
            time=row[8],
        )
        for row in evidence_rows
    ]
    if state_row is None:
        return ConceptRecord(
            label=str(label_row[0]),
            state=NEW_STATE,
            confidence=None,
            source=None,
            updated_at=None,
            evidence=evidence,
        )
    return ConceptRecord(
        label=str(label_row[0]),
        state=str(state_row[0]),
        confidence=str(state_row[1]),
        source=str(state_row[2]),
        updated_at=state_row[3],
        evidence=evidence,
    )


def open_questions(conn: psycopg.Connection[Any], user_id: int) -> list[OpenQuestion]:
    """Return the open lower questions of `user_id`, oldest first, each with its failed answer."""
    rows = conn.execute(
        "SELECT q.id, q.concept_id, c.label, h.kind, h.outcome, h.detail, "
        "COALESCE(a.asked, ''), COALESCE(a.answer, ''), h.at "
        "FROM study_lower_questions q "
        "JOIN concepts c ON c.id = q.concept_id "
        "JOIN study_known_history h ON h.id = q.history_id "
        "LEFT JOIN study_attempts a ON a.id = h.attempt_id "
        "WHERE q.user_id = %s AND q.status = %s AND " + QUESTION_CONCEPT_KNOWN_SQL + " "
        "ORDER BY q.created_at, q.id",
        (user_id, OPEN_STATUS, KNOWN_STATE),
    ).fetchall()
    return [
        OpenQuestion(
            id=int(row[0]),
            concept_id=int(row[1]),
            label=str(row[2]),
            kind=str(row[3]),
            outcome=str(row[4]),
            detail=str(row[5]),
            asked=str(row[6]),
            answer=str(row[7]),
            time=row[8],
        )
        for row in rows
    ]


def question_concept_id(
    conn: psycopg.Connection[Any],
    user_id: int,
    question_id: int,
) -> int | None:
    """Return the concept of lower question `question_id` of `user_id`, open or closed.

    None when the question does not exist for `user_id`. A question's concept never changes, so
    the id read here is still the one of the question when it is answered.
    """
    row = conn.execute(
        "SELECT concept_id FROM study_lower_questions WHERE id = %s AND user_id = %s",
        (question_id, user_id),
    ).fetchone()
    return None if row is None else int(row[0])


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
        group = merge_group(conn, user_id, canonical)
        stored = stored_row(conn, user_id, canonical)
        if stored is None:
            raise LowerQuestionClosedError(
                f"lower question {question_id} has no state on its concept; answer ignored"
            )
        if lower:
            after = Row(LEARNING_STATE, stored.confidence, USER_SOURCE, stored.evidence)
            outcome = LOWERED_OUTCOME
        else:
            after = Row(KNOWN_STATE, stored.confidence, USER_SOURCE, stored.evidence)
            outcome = KEPT_OUTCOME
        changed = row_key(after) != row_key(stored)
        if changed:
            upsert_row(conn, user_id, canonical, after, USER_BASIS)
        write_history(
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


def answer_question(
    conn: psycopg.Connection[Any],
    user_id: int,
    question_id: int,
    *,
    lower: bool,
) -> Recorded:
    """Answer lower question `question_id` of `user_id`: lower the concept, or keep it Known.

    A keep answer also sets the concept's contrary count back to 0: the person confirmed the mark,
    so the hold starts over. The count resets on the canonical concept and on every concept merged
    into it, because a course may map a merged id while the question sits on the canonical one.
    Raises LookupError for another user's or an unknown question, and LowerQuestionClosedError for
    a question that is not open. The writes happen in one transaction.
    """
    with conn.transaction():
        concept_id = question_concept_id(conn, user_id, question_id)
        recorded = settle_lower_question(conn, user_id, question_id, lower=lower)
        if not lower and concept_id is not None:
            canonical = canonical_of(conn, user_id, concept_id)
            reset_contrary_count(conn, user_id, canonical)
            merged_rows = conn.execute(
                "SELECT merged_id FROM concept_merges "
                "WHERE user_id = %s AND canonical_id = %s AND undone_at IS NULL",
                (user_id, canonical),
            ).fetchall()
            for merged_row in merged_rows:
                reset_contrary_count(conn, user_id, int(merged_row[0]))
    return recorded
