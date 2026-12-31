"""One way to record an answer: the attempt row and the evidence it earns, in one transaction.

`record_answer` stores the attempt through `write_attempt` and records one piece of evidence on the
concept of the attempt (or of its point) through `record_evidence`. The evidence names the attempt.
A failure in either step rolls back both, so no attempt row is left without its evidence.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import psycopg

from kata_core.study.attempts import NewAttempt, point_concept_id, write_attempt
from kata_core.study.misconceptions import DEFAULT_RETEST_DAYS
from kata_core.study.scheduler import DEFAULT_TARGET_RETENTION, Verdict
from kata_core.storage.learning_record import (
    EVIDENCE_SOURCE,
    NEW_STATE,
    Evidence,
    lock_user,
    record_evidence,
)

CORRECT_VERDICT: Verdict = "correct"
WRONG_VERDICT: Verdict = "wrong"


@dataclass(frozen=True, slots=True)
class RecordedAnswer:
    """What `record_answer` left: the attempt id, the state now held (`new` when no row) and the
    lower question it opened (None when there is none)."""

    attempt_id: int
    state: str
    question_id: int | None


def record_answer(
    conn: psycopg.Connection[Any],
    attempt: NewAttempt,
    evidence_kind: str,
    *,
    state: str | None = None,
    confidence: str | None = None,
    basis: str | None = None,
    asks_lower: bool = True,
    asks_lower_any_verdict: bool = False,
    state_on_any_verdict: bool = False,
    source: str = EVIDENCE_SOURCE,
    may_lower: bool = False,
    target_retention: float = DEFAULT_TARGET_RETENTION,
    retest_days: int = DEFAULT_RETEST_DAYS,
) -> RecordedAnswer:
    """Store `attempt` and record its evidence in one transaction.

    `state`, `confidence` and `basis` apply to a correct verdict only, unless `state_on_any_verdict`
    is set; then they apply to every verdict. A wrong verdict asks to lower a Known concept when
    `asks_lower` is set; with
    `asks_lower_any_verdict` set, any verdict asks. The concept then stays Known and an open lower
    question points at this attempt. The evidence goes to
    `attempt.concept_id`, or to the concept of `attempt.point_id` when no concept is named.
    Raises ValueError from `write_attempt` or `record_evidence` before the transaction commits, so
    nothing is stored.
    """
    with conn.transaction():
        lock_user(conn, attempt.user_id)
        attempt_id = write_attempt(conn, attempt, target_retention, retest_days)
        concept_id = (
            attempt.concept_id
            if attempt.concept_id is not None
            else point_concept_id(conn, _point_of(attempt))
        )
        sets_state = state_on_any_verdict or attempt.verdict == CORRECT_VERDICT
        recorded = record_evidence(
            conn,
            attempt.user_id,
            concept_id,
            Evidence(
                kind=evidence_kind,
                outcome=attempt.verdict,
                state=state if sets_state else None,
                confidence=confidence if sets_state else None,
                basis=basis if sets_state else None,
                attempt_id=attempt_id,
                at=attempt.at,
                asks_lower=asks_lower
                and (asks_lower_any_verdict or attempt.verdict == WRONG_VERDICT),
                source=source,
                may_lower=may_lower,
            ),
        )
    return RecordedAnswer(
        attempt_id=attempt_id,
        state=NEW_STATE if recorded.state is None else recorded.state,
        question_id=recorded.question_id,
    )


def _point_of(attempt: NewAttempt) -> int:
    """The point of an attempt that names no concept; `write_attempt` has rejected the case where
    it names neither."""
    if attempt.point_id is None:
        raise ValueError("an attempt needs a point or a concept")
    return attempt.point_id
