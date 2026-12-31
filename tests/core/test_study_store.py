"""Attempt and known stores (task-6): history rows, never-lower guard, rollback, isolation, replay.

Automatic lowering is not tested here: it is a question the learner answers, see the lower question
tests of the learning record (tests/core/test_learning_record.py, tests/core/test_lower_questions.py).
"""

from __future__ import annotations

import inspect
from datetime import UTC, datetime, timedelta
from typing import Any, cast

import psycopg
import pytest
from kata_core.storage.learning_record import Evidence, record_evidence, record_mark
from kata_core.storage.users import create_user
from kata_core.study import attempts as attempts_module
from kata_core.study.attempts import NewAttempt, attempts_for_point, write_attempt
from kata_core.study.known import get_known, known_for_user
from kata_core.study.scheduler import Verdict, replay
from support.concepts import mark_merged, seed_concept
from support.scratch_db import ScratchDatabase

START = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
USER_A = 1
USER_B = 2


@pytest.fixture(autouse=True)
def _two_users(db: ScratchDatabase) -> None:
    """Create the two users the tests name by USER_A and USER_B, so the concept helper finds them."""
    with db.connect() as conn:
        assert create_user(conn, "alice") == USER_A
        assert create_user(conn, "bob") == USER_B


def _seed(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Seed two concepts and a point on the first; return their ids by name."""
    concept_id = seed_concept(conn, "Cell", USER_A)
    other_id = seed_concept(conn, "Membrane", USER_A)
    point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, 'q1', 'a', 'core', 'recall', 'k1') RETURNING id",
        (concept_id,),
    ).fetchone()
    assert point is not None
    return {"concept": concept_id, "other": other_id, "point": int(point[0])}


def _attempt(ids: dict[str, int], verdict: Verdict, minutes: int, user: int = USER_A) -> NewAttempt:
    return NewAttempt(
        user_id=user,
        point_id=ids["point"],
        mode="quiz",
        qtype="recall",
        verdict=verdict,
        grader="exact",
        at=START + timedelta(minutes=minutes),
    )


def _set(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    state: str,
    confidence: str,
    basis: str | None,
) -> bool:
    """Record study evidence that supports `state`. Returns True when the state row changed."""
    evidence = Evidence(
        kind="study_quiz", outcome="correct", state=state, confidence=confidence, basis=basis
    )
    return record_evidence(conn, user_id, concept_id, evidence).changed


def _count(conn: psycopg.Connection[Any], table: str) -> int:
    row = conn.execute(f"SELECT count(*) FROM {table}").fetchone()
    assert row is not None
    return int(row[0])


def test_write_attempt_inserts_row_and_point_state_equals_replay(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        steps: list[tuple[int, Verdict]] = [
            (0, "correct"),
            (60, "partial"),
            (2000, "wrong"),
            (3000, "correct"),
        ]
        for minutes, verdict in steps:
            write_attempt(conn, _attempt(ids, verdict, minutes))
        stored = conn.execute(
            "SELECT stability, difficulty, reps, lapses, last_seen, next_review "
            "FROM study_point_state WHERE user_id = %s AND point_id = %s",
            (USER_A, ids["point"]),
        ).fetchone()
        assert stored is not None
        expected = replay(attempts_for_point(conn, USER_A, ids["point"]))
        assert expected is not None
        assert stored[0] == pytest.approx(expected.stability)
        assert stored[1] == pytest.approx(expected.difficulty)
        assert (stored[2], stored[3]) == (expected.reps, expected.lapses)
        assert stored[4] == expected.last_seen
        assert stored[5] == expected.next_review
        assert _count(conn, "study_attempts") == 4


def test_skipped_verdict_stores_attempt_and_leaves_state_unchanged(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "correct", 0))
        before = conn.execute(
            "SELECT stability, reps, next_review FROM study_point_state WHERE point_id = %s",
            (ids["point"],),
        ).fetchone()
        write_attempt(conn, _attempt(ids, "skipped", 30))
        after = conn.execute(
            "SELECT stability, reps, next_review FROM study_point_state WHERE point_id = %s",
            (ids["point"],),
        ).fetchone()
        assert before == after
        assert _count(conn, "study_attempts") == 2


def test_out_of_order_attempt_is_refused_and_leaves_no_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        write_attempt(conn, _attempt(ids, "correct", 60))
        with pytest.raises(ValueError, match="time order"):
            write_attempt(conn, _attempt(ids, "wrong", 0))
        assert _count(conn, "study_attempts") == 1


def test_attempts_module_has_no_update_or_delete_function() -> None:
    own = [
        name
        for name, obj in vars(attempts_module).items()
        if inspect.isfunction(obj) and obj.__module__ == attempts_module.__name__
    ]
    assert not [name for name in own if name.startswith(("update", "delete"))]


def test_record_evidence_writes_history_row_and_none_for_no_op(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        assert _set(conn, USER_A, ids["concept"], "learning", "provisional", "quiz")
        assert _count(conn, "study_known_history") == 1
        assert not _set(conn, USER_A, ids["concept"], "learning", "provisional", "quiz")
        last = conn.execute(
            "SELECT from_state, to_state FROM study_known_history ORDER BY id DESC LIMIT 1"
        ).fetchone()
        assert last == (None, None)


def test_lower_evidence_is_ignored_and_keeps_known(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        _set(conn, USER_A, ids["concept"], "known", "confirmed", "quiz")
        changed = _set(conn, USER_A, ids["concept"], "learning", "provisional", "user")
        assert not changed
        known = get_known(conn, USER_A, ids["concept"])
        assert known is not None
        assert (known.state, known.confidence) == ("known", "confirmed")


def test_page_mark_alone_is_known_for_user(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        record_mark(conn, USER_A, ids["concept"], "known")
        rows = known_for_user(conn, USER_A)
        assert [(row.concept_id, row.state) for row in rows] == [(ids["concept"], "known")]


class _StatementRecorder:
    """Wraps a connection and records each executed SQL text with its params, in order."""

    def __init__(self, conn: psycopg.Connection[Any]) -> None:
        self._conn = conn
        self.statements: list[tuple[str, Any]] = []

    def execute(self, sql: str, params: Any = None) -> Any:
        self.statements.append((sql, params))
        return self._conn.execute(sql, params)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._conn, name)


def test_record_evidence_takes_per_user_advisory_lock_before_first_insert(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        recorder = _StatementRecorder(conn)
        recording_conn = cast("psycopg.Connection[Any]", recorder)
        _set(recording_conn, USER_A, ids["concept"], "learning", "provisional", "quiz")
        lock_at = [
            index
            for index, (sql, params) in enumerate(recorder.statements)
            if "pg_advisory_xact_lock" in sql and params == (f"study_known:{USER_A}", 0)
        ]
        insert_at = [
            index
            for index, (sql, _) in enumerate(recorder.statements)
            if sql.lstrip().startswith("INSERT INTO study_known ")
        ]
        assert len(lock_at) == 1
        assert insert_at, "record_evidence on a first change must insert a study_known row"
        assert lock_at[0] < insert_at[0]


def test_merged_concept_resolves_on_write_and_read(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        mark_merged(conn, USER_A, ids["other"], ids["concept"])
        _set(conn, USER_A, ids["other"], "learning", "provisional", "quiz")
        rows = known_for_user(conn, USER_A)
        assert [row.concept_id for row in rows] == [ids["concept"]]
        via_merged = get_known(conn, USER_A, ids["other"])
        assert via_merged is not None and via_merged.concept_id == ids["concept"]


def test_known_row_written_before_merge_resolves_in_known_for_user(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        _set(conn, USER_A, ids["concept"], "learning", "provisional", "quiz")
        mark_merged(conn, USER_A, ids["concept"], ids["other"])
        rows = known_for_user(conn, USER_A)
        assert [row.concept_id for row in rows] == [ids["other"]]
        via_merged = get_known(conn, USER_A, ids["concept"])
        assert via_merged is not None and via_merged.concept_id == ids["other"]
        assert via_merged.state == rows[0].state


def test_lower_evidence_after_merge_keeps_known_on_read(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        _set(conn, USER_A, ids["other"], "known", "confirmed", "quiz")
        mark_merged(conn, USER_A, ids["other"], ids["concept"])
        _set(conn, USER_A, ids["concept"], "learning", "provisional", "quiz")
        known = get_known(conn, USER_A, ids["concept"])
        assert known is not None
        assert (known.state, known.confidence) == ("known", "confirmed")
        assert [row.concept_id for row in known_for_user(conn, USER_A)] == [ids["concept"]]


def test_first_attempts_on_two_user_point_pairs_equal_replay(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        for user in (USER_A, USER_B):
            write_attempt(conn, _attempt(ids, "correct", 0, user=user))
        for user in (USER_A, USER_B):
            stored = attempts_for_point(conn, user, ids["point"])
            state = conn.execute(
                "SELECT reps FROM study_point_state WHERE user_id = %s AND point_id = %s",
                (user, ids["point"]),
            ).fetchone()
            assert state is not None and state[0] == len(stored) == 1


def test_rollback_leaves_neither_attempt_nor_known_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        with pytest.raises(RuntimeError, match="abort"):
            with conn.transaction():
                write_attempt(conn, _attempt(ids, "correct", 0))
                _set(conn, USER_A, ids["concept"], "learning", "provisional", "quiz")
                raise RuntimeError("abort")
        assert _count(conn, "study_attempts") == 0
        assert _count(conn, "study_known") == 0
        assert _count(conn, "study_known_history") == 0
        assert _count(conn, "study_point_state") == 0


def test_user_isolation_user_b_never_reads_or_changes_user_a(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        _set(conn, USER_A, ids["concept"], "known", "confirmed", "quiz")
        write_attempt(conn, _attempt(ids, "correct", 0))
        assert get_known(conn, USER_B, ids["concept"]) is None
        assert known_for_user(conn, USER_B) == []
        _set(conn, USER_B, ids["concept"], "new", "provisional", None)
        known_a = get_known(conn, USER_A, ids["concept"])
        assert known_a is not None and known_a.state == "known"
        assert attempts_for_point(conn, USER_B, ids["point"]) == []
        assert len(attempts_for_point(conn, USER_A, ids["point"])) == 1
