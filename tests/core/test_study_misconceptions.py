"""Misconceptions (task-15): rows on a wrong attempt, retest timing, retest result, planner type."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
from kata_core.storage.users import create_user
from kata_core.study.attempts import NewAttempt, write_attempt
from kata_core.study.misconceptions import due_retests
from kata_core.study.scheduler import Verdict
from kata_core.study.session import CandidatePoint, StudyProfile, plan_session
from support.concepts import seed_concept
from support.scratch_db import ScratchDatabase

START = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
USER_A = 1
USER_B = 2
RETEST_DAYS = 7


def _seed(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Insert one user, one concept for that user and one point on it; return their ids by name."""
    user = create_user(conn, "alice")
    concept = seed_concept(conn, "Cell", user)
    point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, 'q1', 'a', 'core', 'recall', 'k1') RETURNING id",
        (concept,),
    ).fetchone()
    assert point is not None
    return {"concept": concept, "point": int(point[0])}


def _attempt(
    ids: dict[str, int],
    verdict: Verdict,
    days: int,
    *,
    wrong_kind: str | None = None,
    qtype: str = "recall",
    user: int = USER_A,
) -> NewAttempt:
    return NewAttempt(
        user_id=user,
        point_id=ids["point"],
        mode="quiz",
        qtype=qtype,
        verdict=verdict,
        grader="exact",
        at=START + timedelta(days=days),
        wrong_kind=wrong_kind,
    )


def _misconception_rows(conn: psycopg.Connection[Any], user: int = USER_A) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT status, retest_after, failed_qtype, retest_attempt_id "
        "FROM study_misconceptions WHERE user_id = %s ORDER BY id",
        (user,),
    ).fetchall()


def _profile() -> StudyProfile:
    return StudyProfile(
        daily_cap=10,
        daily_minutes=60,
        seconds_per_item=30.0,
        interval_bias=1.0,
        target_retention=0.85,
    )


def test_wrong_confused_with_opens_a_row_due_after_retest_days(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="confused_with"))
        rows = _misconception_rows(conn)
    assert len(rows) == 1
    assert rows[0][0] == "open"
    assert rows[0][1] == START + timedelta(days=RETEST_DAYS)
    assert rows[0][2] == "recall"


def test_wrong_fact_opens_a_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="wrong_fact"))
        rows = _misconception_rows(conn)
    assert len(rows) == 1


def test_missing_wrong_kind_opens_no_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="missing"))
        rows = _misconception_rows(conn)
    assert rows == []


def test_other_wrong_kind_and_no_kind_open_no_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="other"))
        write_attempt(conn, _attempt(ids, "wrong", 1))
        rows = _misconception_rows(conn)
    assert rows == []


def test_correct_verdict_with_misconception_kind_opens_no_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "correct", 0, wrong_kind="wrong_fact"))
        rows = _misconception_rows(conn)
    assert rows == []


def test_not_due_before_retest_days_and_due_after(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="confused_with", qtype="why"))
        before = due_retests(conn, USER_A, START + timedelta(days=RETEST_DAYS - 1))
        after = due_retests(conn, USER_A, START + timedelta(days=RETEST_DAYS + 1))
    assert before == []
    assert [(due.point_id, due.failed_qtype) for due in after] == [(str(ids["point"]), "why")]


def test_retest_passed_with_another_type_fixes_the_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="wrong_fact"))
        write_attempt(conn, _attempt(ids, "correct", RETEST_DAYS + 1, qtype="why"))
        rows = _misconception_rows(conn)
        still_due = due_retests(conn, USER_A, START + timedelta(days=RETEST_DAYS + 2))
    assert rows[0][0] == "fixed"
    assert rows[0][3] is not None
    assert still_due == []


def test_retest_failed_reopens_with_new_due_time(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="wrong_fact"))
        write_attempt(conn, _attempt(ids, "wrong", RETEST_DAYS + 1, qtype="why"))
        rows = _misconception_rows(conn)
        not_yet = due_retests(conn, USER_A, START + timedelta(days=2 * RETEST_DAYS))
        again = due_retests(conn, USER_A, START + timedelta(days=2 * RETEST_DAYS + 2))
    assert rows[0][0] == "again"
    assert rows[0][1] == START + timedelta(days=2 * RETEST_DAYS + 1)
    assert not_yet == []
    assert [due.point_id for due in again] == [str(ids["point"])]


def test_misconceptions_are_isolated_per_user(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="confused_with", user=USER_A))
        write_attempt(conn, _attempt(ids, "correct", RETEST_DAYS + 1, qtype="why", user=USER_B))
        rows_a = _misconception_rows(conn, USER_A)
        due_b = due_retests(conn, USER_B, START + timedelta(days=RETEST_DAYS + 2))
        due_a = due_retests(conn, USER_A, START + timedelta(days=RETEST_DAYS + 2))
    assert rows_a[0][0] == "open"
    assert due_b == []
    assert len(due_a) == 1


def _candidate(point_id: str, concept: str, priority: int, retrievability: float) -> CandidatePoint:
    return CandidatePoint(
        point_id=point_id,
        concept=concept,
        priority=priority,
        qtype="recall",
        owner=None,
        merged=False,
        reported=False,
        state="review",
        next_review=START,
        retrievability=retrievability,
    )


def test_planner_retest_takes_a_type_other_than_the_failed_one() -> None:
    # The non-retest point is core and least recalled, so only the retest rule puts retest first.
    other = _candidate("other", "Math", priority=0, retrievability=0.1)
    retest = _candidate("retest", "Cell", priority=1, retrievability=0.5)
    result = plan_session(
        user_id="me",
        candidates=[other, retest],
        requires=[],
        known=[],
        profile=_profile(),
        now=START + timedelta(days=RETEST_DAYS + 1),
        retest_point_ids=["retest"],
        retest_failed_qtypes={"retest": "recall"},
    )
    assert [item.point_id for item in result] == ["retest", "other"]
    assert result[0].qtype != "recall"


def test_failed_retest_moves_failed_qtype_so_next_retest_differs(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="wrong_fact", qtype="recall"))
        write_attempt(conn, _attempt(ids, "wrong", RETEST_DAYS + 1, qtype="why"))
        due = due_retests(conn, USER_A, START + timedelta(days=2 * RETEST_DAYS + 2))
    assert [(item.point_id, item.failed_qtype) for item in due] == [(str(ids["point"]), "why")]
    retest = _candidate(str(ids["point"]), "Cell", priority=1, retrievability=0.5)
    result = plan_session(
        user_id="me",
        candidates=[retest],
        requires=[],
        known=[],
        profile=_profile(),
        now=START + timedelta(days=2 * RETEST_DAYS + 2),
        retest_point_ids=[str(item.point_id) for item in due],
        retest_failed_qtypes={str(item.point_id): item.failed_qtype for item in due},
    )
    assert [item.point_id for item in result] == [str(ids["point"])]
    assert result[0].qtype != "why"


def test_wrong_attempt_on_a_due_open_row_reopens_it_without_a_second_row(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="wrong_fact"))
        write_attempt(conn, _attempt(ids, "wrong", RETEST_DAYS + 1, wrong_kind="wrong_fact"))
        rows = _misconception_rows(conn)
        due = due_retests(conn, USER_A, START + timedelta(days=3 * RETEST_DAYS))
    assert [row[0] for row in rows] == ["again"]
    assert [entry.point_id for entry in due] == [str(ids["point"])]


def test_due_retests_output_feeds_the_planner_unconverted(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "wrong", 0, wrong_kind="wrong_fact", qtype="recall"))
        write_attempt(conn, _attempt(ids, "wrong", RETEST_DAYS + 1, qtype="why"))
        due = due_retests(conn, USER_A, START + timedelta(days=2 * RETEST_DAYS + 2))
    retest = _candidate(str(ids["point"]), "Cell", priority=1, retrievability=0.5)
    result = plan_session(
        user_id="me",
        candidates=[retest],
        requires=[],
        known=[],
        profile=_profile(),
        now=START + timedelta(days=2 * RETEST_DAYS + 2),
        retest_point_ids=[item.point_id for item in due],
        retest_failed_qtypes={item.point_id: item.failed_qtype for item in due},
    )
    assert [item.point_id for item in result] == [str(ids["point"])]
    assert result[0].qtype != "why"


def test_retest_days_sets_the_opening_gap(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(
            conn,
            _attempt(ids, "wrong", 0, wrong_kind="confused_with"),
            retest_days=2 * RETEST_DAYS,
        )
        rows = _misconception_rows(conn)
    assert rows[0][1] == START + timedelta(days=2 * RETEST_DAYS)
