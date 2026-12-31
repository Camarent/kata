"""Cold tests (task-5): one lazily picked retest of a known concept per interval, and its verdict.

`pick_cold_test` returns the user's open cold test, or creates one for a known concept when no
cold test was created within the interval. `record_cold_test_answer` records the answer through
`record_answer` with evidence kind `cold_test` and sets the outcome. A fail keeps the known concept
Known and opens a lower question on the attempt, so the learner decides whether to lower it.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

import psycopg

from kata_core.study.answers import record_answer
from kata_core.study.attempts import NewAttempt
from kata_core.study.known import (
    KNOWN_STATE,
    LOCK_KEY_PREFIX,
    LOCK_KEY_SEED,
    Known,
    known_for_user,
)
from kata_core.study.scheduler import Verdict

COLD_TEST_MODE = "cold_test"
OUTCOME_PASS = "pass"
OUTCOME_FAIL = "fail"
PICK_DIGEST_BYTES = 8
PICK_MONTH_FORMAT = "%Y-%m"


@dataclass(frozen=True, slots=True)
class ColdTest:
    """One row of study_cold_tests. `outcome` is None while the cold test is open."""

    id: int
    user_id: int
    concept_id: int
    due_on: date
    attempt_id: int | None
    outcome: str | None


def pick_cold_test(
    conn: psycopg.Connection[Any],
    user_id: int,
    now: datetime,
    interval_days: int,
) -> ColdTest | None:
    """Return the open cold test of `user_id`, or create one for a known concept.

    `interval_days` is the cold test interval from the study config; the caller passes it.
    An open row is returned as it is, whatever its age. Otherwise no row is created while another
    cold test was created within `interval_days` of `now`; when none was, the known concept is
    picked from the user id and the UTC year-month of `now` (a hash, so equal inputs give the same
    concept). Returns None when the user has no known concept or the interval is still running.
    The check and the insert run in one transaction under the user's advisory lock, so two
    concurrent picks for one user cannot both create a row.
    Raises ValueError when `now` is naive or `interval_days` is below 1.
    """
    if now.tzinfo is None:
        raise ValueError("cold test time must be timezone-aware")
    if interval_days < 1:
        raise ValueError(f"cold test interval must be at least 1 day, got {interval_days}")
    with conn.transaction():
        conn.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s, %s))",
            (f"{LOCK_KEY_PREFIX}{user_id}", LOCK_KEY_SEED),
        )
        open_test = _open_cold_test(conn, user_id)
        if open_test is not None:
            return open_test
        if _created_since(conn, user_id, now - timedelta(days=interval_days)):
            return None
        concept_id = _pick_concept(user_id, now, known_for_user(conn, user_id))
        if concept_id is None:
            return None
        return _create_cold_test(conn, user_id, concept_id, now)


def record_cold_test_answer(
    conn: psycopg.Connection[Any],
    cold_test: ColdTest,
    point_id: int,
    verdict: Verdict,
    grader: str,
    at: datetime,
    *,
    answer: str,
) -> int:
    """Store the learner's `answer` to `cold_test` on `point_id` and set its outcome. Returns the attempt id.

    The attempt stores the question of the point as asked. `correct` sets the outcome to pass and
    leaves the state as it was. `wrong` sets it to fail and keeps a Known concept Known, opening a
    lower question on the attempt. Raises ValueError for any other verdict, a point not on the cold
    test's concept, a cold test already answered, or a cold test that belongs to another user.
    """
    if verdict not in ("correct", "wrong"):
        raise ValueError(f"cold test verdict must be correct or wrong, got {verdict!r}")
    point_concept_id, _priority, qtype, question = _point(conn, point_id)
    if point_concept_id != cold_test.concept_id:
        raise ValueError(f"point {point_id} is not on the concept of cold test {cold_test.id}")
    outcome = OUTCOME_PASS if verdict == "correct" else OUTCOME_FAIL
    with conn.transaction():
        recorded = record_answer(
            conn,
            NewAttempt(
                user_id=cold_test.user_id,
                mode=COLD_TEST_MODE,
                qtype=qtype,
                verdict=verdict,
                grader=grader,
                at=at,
                point_id=point_id,
                concept_id=cold_test.concept_id,
                asked=question,
                answer=answer,
            ),
            COLD_TEST_MODE,
        )
        claimed = conn.execute(
            "UPDATE study_cold_tests SET attempt_id = %s, outcome = %s "
            "WHERE id = %s AND user_id = %s AND outcome IS NULL RETURNING id",
            (recorded.attempt_id, outcome, cold_test.id, cold_test.user_id),
        ).fetchone()
        if claimed is None:
            raise ValueError(f"cold test {cold_test.id} is not open for user {cold_test.user_id}")
    return recorded.attempt_id


def _open_cold_test(conn: psycopg.Connection[Any], user_id: int) -> ColdTest | None:
    row = conn.execute(
        "SELECT id, user_id, concept_id, due_on, attempt_id, outcome FROM study_cold_tests "
        "WHERE user_id = %s AND outcome IS NULL ORDER BY id LIMIT 1",
        (user_id,),
    ).fetchone()
    if row is None:
        return None
    return ColdTest(int(row[0]), int(row[1]), int(row[2]), row[3], row[4], row[5])


def _created_since(conn: psycopg.Connection[Any], user_id: int, since: datetime) -> bool:
    row = conn.execute(
        "SELECT 1 FROM study_cold_tests WHERE user_id = %s AND created_at > %s LIMIT 1",
        (user_id, since),
    ).fetchone()
    return row is not None


def _pick_concept(user_id: int, now: datetime, known: list[Known]) -> int | None:
    candidates = sorted(item.concept_id for item in known if item.state == KNOWN_STATE)
    if not candidates:
        return None
    month = now.astimezone(UTC).strftime(PICK_MONTH_FORMAT)
    digest = hashlib.sha256(f"{user_id}:{month}".encode()).digest()
    return candidates[int.from_bytes(digest[:PICK_DIGEST_BYTES], "big") % len(candidates)]


def _create_cold_test(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int, now: datetime
) -> ColdTest:
    due_on = now.astimezone(UTC).date()
    row = conn.execute(
        "INSERT INTO study_cold_tests (user_id, concept_id, due_on, created_at) "
        "VALUES (%s, %s, %s, %s) RETURNING id",
        (user_id, concept_id, due_on, now),
    ).fetchone()
    if row is None:
        raise RuntimeError("INSERT INTO study_cold_tests returned no row")
    return ColdTest(int(row[0]), user_id, concept_id, due_on, None, None)


def _point(conn: psycopg.Connection[Any], point_id: int) -> tuple[int, str, str, str]:
    row = conn.execute(
        "SELECT concept_id, priority, qtype, question FROM kg_points WHERE id = %s", (point_id,)
    ).fetchone()
    if row is None:
        raise ValueError(f"unknown point {point_id}")
    return int(row[0]), str(row[1]), str(row[2]), str(row[3])
