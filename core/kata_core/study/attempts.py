"""Attempt store (L5, L6): one study_attempts row per scored attempt and the point state it moves.

`write_attempt` inserts the attempt and, when it names a point, advances study_point_state through
`update_state`, in one transaction. A skipped verdict is stored and leaves the point state unchanged.
There is no update or delete function: attempts are an append-only history and point state is a
replay of it (`scheduler.replay`).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from kata_core.study.scheduler import (
    DEFAULT_TARGET_RETENTION,
    Attempt,
    PointState,
    Verdict,
    update_state,
)
from kata_core.study.misconceptions import (
    DEFAULT_RETEST_DAYS,
    record_misconception,
    record_retest,
)

LOCK_KEY_PREFIX = "study_point_state:"
LOCK_KEY_SEED = 0


@dataclass(frozen=True, slots=True)
class NewAttempt:
    """One scored attempt to store. `at` is the time of the attempt (timezone-aware, UTC)."""

    user_id: int
    mode: str
    qtype: str
    verdict: Verdict
    grader: str
    at: datetime
    point_id: int | None = None
    concept_id: int | None = None
    asked: str = ""
    answer: str = ""
    wrong_kind: str | None = None
    wrong_detail: str = ""
    confused_concept_id: int | None = None
    model: str = ""
    prompt_version: str = ""
    duration_ms: int | None = None


def write_attempt(
    conn: psycopg.Connection[Any],
    attempt: NewAttempt,
    target_retention: float = DEFAULT_TARGET_RETENTION,
    retest_days: int = DEFAULT_RETEST_DAYS,
) -> int:
    """Store `attempt` and advance its point state. Returns the new study_attempts id.

    A wrong attempt with a misconception `wrong_kind` opens a retest `retest_days` out, and a
    scored attempt on a due misconception records its retest result (see `misconceptions`).
    Raises ValueError when the attempt names neither a point nor a concept, when `at` is naive,
    or when `at` is earlier than the last review of the point (from `update_state`).
    The attempt row, the point state row and the misconception rows are written in one transaction.
    """
    if attempt.point_id is None and attempt.concept_id is None:
        raise ValueError("an attempt needs a point or a concept")
    if attempt.at.tzinfo is None:
        raise ValueError("attempt time must be timezone-aware")
    with conn.transaction():
        attempt_id = _insert_attempt(conn, attempt)
        if attempt.point_id is not None:
            _advance_point(conn, attempt, target_retention)
        record_retest(conn, attempt, attempt_id, retest_days)
        record_misconception(conn, attempt, attempt_id, retest_days)
    return attempt_id


def _insert_attempt(conn: psycopg.Connection[Any], attempt: NewAttempt) -> int:
    row = conn.execute(
        "INSERT INTO study_attempts (user_id, point_id, concept_id, mode, qtype, asked, answer, "
        "verdict, wrong_kind, wrong_detail, confused_concept_id, grader, model, prompt_version, "
        "duration_ms, created_at) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
        (
            attempt.user_id,
            attempt.point_id,
            attempt.concept_id,
            attempt.mode,
            attempt.qtype,
            attempt.asked,
            attempt.answer,
            attempt.verdict,
            attempt.wrong_kind,
            attempt.wrong_detail,
            attempt.confused_concept_id,
            attempt.grader,
            attempt.model,
            attempt.prompt_version,
            attempt.duration_ms,
            attempt.at,
        ),
    ).fetchone()
    if row is None:
        raise RuntimeError("INSERT INTO study_attempts returned no row")
    return int(row[0])


def _advance_point(
    conn: psycopg.Connection[Any],
    attempt: NewAttempt,
    target_retention: float,
) -> None:
    """Apply the attempt to the point state. Writes only when the scheduler returns a new state."""
    point_id = attempt.point_id
    if point_id is None:
        raise RuntimeError("_advance_point called without a point")
    # A first attempt has no row to lock; the advisory lock serializes it per user and point.
    conn.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended(%s, %s))",
        (f"{LOCK_KEY_PREFIX}{attempt.user_id}:{point_id}", LOCK_KEY_SEED),
    )
    row = conn.execute(
        "SELECT stability, difficulty, reps, lapses, last_seen, next_review "
        "FROM study_point_state WHERE user_id = %s AND point_id = %s FOR UPDATE",
        (attempt.user_id, point_id),
    ).fetchone()
    current = None if row is None else PointState(*row)
    new = update_state(current, attempt.verdict, attempt.at, target_retention)
    if new is None or new is current:
        return
    conn.execute(
        "INSERT INTO study_point_state (user_id, point_id, stability, difficulty, reps, lapses, "
        "last_seen, next_review) VALUES (%s, %s, %s, %s, %s, %s, %s, %s) "
        "ON CONFLICT (user_id, point_id) DO UPDATE SET stability = EXCLUDED.stability, "
        "difficulty = EXCLUDED.difficulty, reps = EXCLUDED.reps, lapses = EXCLUDED.lapses, "
        "last_seen = EXCLUDED.last_seen, next_review = EXCLUDED.next_review",
        (
            attempt.user_id,
            point_id,
            new.stability,
            new.difficulty,
            new.reps,
            new.lapses,
            new.last_seen,
            new.next_review,
        ),
    )


def point_concept_id(conn: psycopg.Connection[Any], point_id: int) -> int:
    """Return the concept of kg point `point_id`; RuntimeError when the point row is missing."""
    row = conn.execute("SELECT concept_id FROM kg_points WHERE id = %s", (point_id,)).fetchone()
    if row is None:
        raise RuntimeError(
            f"no kg_points row for point {point_id} after its attempt was stored"
        )
    return int(row[0])


def attempts_for_point(conn: psycopg.Connection[Any], user_id: int, point_id: int) -> list[Attempt]:
    """Return the scored attempts of one user on one point, in time order (input to `replay`)."""
    rows = conn.execute(
        "SELECT verdict, created_at FROM study_attempts "
        "WHERE user_id = %s AND point_id = %s ORDER BY created_at, id",
        (user_id, point_id),
    ).fetchall()
    return [Attempt(verdict=row[0], at=row[1]) for row in rows]


@dataclass(frozen=True, slots=True)
class StoredAttempt:
    """One stored attempt as its owner reads it back."""

    id: int
    point_id: int | None
    concept_id: int | None
    mode: str
    qtype: str
    verdict: str
    grader: str
    created_at: datetime


def attempts_for_user(
    conn: psycopg.Connection[Any], user_id: int, limit: int
) -> list[StoredAttempt]:
    """Return up to `limit` attempts of `user_id`, newest first."""
    rows = conn.execute(
        "SELECT id, point_id, concept_id, mode, qtype, verdict, grader, created_at "
        "FROM study_attempts WHERE user_id = %s ORDER BY created_at DESC, id DESC LIMIT %s",
        (user_id, limit),
    ).fetchall()
    return [
        StoredAttempt(
            id=int(row[0]),
            point_id=None if row[1] is None else int(row[1]),
            concept_id=None if row[2] is None else int(row[2]),
            mode=row[3],
            qtype=row[4],
            verdict=row[5],
            grader=row[6],
            created_at=row[7],
        )
        for row in rows
    ]
