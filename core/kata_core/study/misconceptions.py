"""Misconceptions (L9): a wrong attempt that names a confused concept or a wrong fact opens a retest.

`record_misconception` opens a row when a wrong attempt carries a `wrong_kind` in
`MISCONCEPTION_KINDS`; `record_retest` reads a later attempt on the same point once the row is due.
A correct retest fixes the row; any other verdict reopens it with a new `retest_after`. The attempt
writer calls both inside its transaction. `due_retests` lists the open rows the planner retests first.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

import psycopg

if TYPE_CHECKING:
    # Type-only: attempts.py imports this module, so a runtime import would be a cycle.
    from kata_core.study.attempts import NewAttempt

MISCONCEPTION_KINDS = frozenset({"confused_with", "wrong_fact"})
# Gap before a misconception is retested; the example config sets study.misconception_retest_days to 7.
DEFAULT_RETEST_DAYS = 7
OPEN_STATUSES = ("open", "again")


@dataclass(frozen=True, slots=True)
class DueRetest:
    """One open misconception that is due: its point and the question type it failed on."""

    point_id: str
    failed_qtype: str


def record_misconception(
    conn: psycopg.Connection[Any],
    attempt: NewAttempt,
    attempt_id: int,
    retest_days: int = DEFAULT_RETEST_DAYS,
) -> None:
    """Open a study_misconceptions row for a wrong attempt with a misconception `wrong_kind`.

    Writes nothing for any other verdict, for a missing or other `wrong_kind`, or for an attempt
    with no point, and no second row while the point has an open one (`record_retest` moves it).
    The row is due `retest_days` after the attempt time.
    """
    if attempt.point_id is None or attempt.verdict != "wrong":
        return
    if attempt.wrong_kind not in MISCONCEPTION_KINDS:
        return
    open_row = conn.execute(
        "SELECT 1 FROM study_misconceptions WHERE user_id = %s AND point_id = %s "
        "AND status = ANY(%s) LIMIT 1",
        (attempt.user_id, attempt.point_id, list(OPEN_STATUSES)),
    ).fetchone()
    if open_row is not None:
        return
    concept_id = attempt.concept_id
    if concept_id is None:
        found = conn.execute(
            "SELECT concept_id FROM kg_points WHERE id = %s", (attempt.point_id,)
        ).fetchone()
        if found is None:
            raise ValueError(f"no kg_points row for point {attempt.point_id}")
        concept_id = int(found[0])
    conn.execute(
        "INSERT INTO study_misconceptions (user_id, point_id, concept_id, wrong_kind, detail, "
        "from_attempt_id, failed_qtype, retest_after) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
        (
            attempt.user_id,
            attempt.point_id,
            concept_id,
            attempt.wrong_kind,
            attempt.wrong_detail,
            attempt_id,
            attempt.qtype,
            attempt.at + timedelta(days=retest_days),
        ),
    )


def record_retest(
    conn: psycopg.Connection[Any],
    attempt: NewAttempt,
    attempt_id: int,
    retest_days: int = DEFAULT_RETEST_DAYS,
) -> None:
    """Apply a scored attempt to the open misconceptions of its point that are due.

    A `correct` verdict sets status `fixed`. Any other scored verdict (`partial`, `wrong`) sets
    status `again`, moves `retest_after` to `retest_days` after the attempt, and sets `failed_qtype`
    to this attempt's type, so the next retest takes another type. A skipped verdict and an attempt
    with no point change nothing. Rows not yet due are left alone.
    """
    if attempt.point_id is None or attempt.verdict == "skipped":
        return
    if attempt.verdict == "correct":
        conn.execute(
            "UPDATE study_misconceptions SET status = 'fixed', retest_attempt_id = %s "
            "WHERE user_id = %s AND point_id = %s AND status = ANY(%s) AND retest_after <= %s",
            (attempt_id, attempt.user_id, attempt.point_id, list(OPEN_STATUSES), attempt.at),
        )
        return
    conn.execute(
        "UPDATE study_misconceptions SET status = 'again', retest_attempt_id = %s, "
        "retest_after = %s, failed_qtype = %s WHERE user_id = %s AND point_id = %s "
        "AND status = ANY(%s) AND retest_after <= %s",
        (
            attempt_id,
            attempt.at + timedelta(days=retest_days),
            attempt.qtype,
            attempt.user_id,
            attempt.point_id,
            list(OPEN_STATUSES),
            attempt.at,
        ),
    )


def due_retests(
    conn: psycopg.Connection[Any],
    user_id: int,
    now: datetime,
) -> list[DueRetest]:
    """Return the open misconceptions of one user that are due at `now`, oldest due first."""
    rows = conn.execute(
        "SELECT point_id, failed_qtype FROM study_misconceptions "
        "WHERE user_id = %s AND status = ANY(%s) AND retest_after <= %s "
        "ORDER BY retest_after, id",
        (user_id, list(OPEN_STATUSES), now),
    ).fetchall()
    # str ids: the planner keys its retest lists by str point id, so return str to match.
    return [DueRetest(point_id=str(row[0]), failed_qtype=row[1]) for row in rows]
