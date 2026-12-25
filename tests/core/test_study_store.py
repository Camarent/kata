"""Attempt and known stores (task-6): history rows, never-lower guard, rollback, isolation, replay."""

from __future__ import annotations

import inspect
from datetime import UTC, datetime, timedelta
from typing import Any, cast

import psycopg
import pytest
from kata_core.study import attempts as attempts_module
from kata_core.study.attempts import NewAttempt, attempts_for_point, write_attempt
from kata_core.study.known import (
    COLD_TEST_REASON,
    FAILED_ANSWER_REASON,
    get_known,
    known_for_user,
    lower_after_failed_answer,
    set_known,
)
from kata_core.study.scheduler import Verdict, replay
from support.scratch_db import ScratchDatabase

START = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
USER_A = 1
USER_B = 2


def _seed(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Insert two concepts and a point on the first; return their ids by name."""
    concept = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Cell', 'cell') RETURNING id"
    ).fetchone()
    other = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Membrane', 'membrane') RETURNING id"
    ).fetchone()
    assert concept is not None and other is not None
    point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, 'q1', 'a', 'core', 'recall', 'k1') RETURNING id",
        (concept[0],),
    ).fetchone()
    assert point is not None
    return {"concept": int(concept[0]), "other": int(other[0]), "point": int(point[0])}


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


def test_set_known_writes_history_row_and_none_for_no_op(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        assert set_known(conn, USER_A, ids["concept"], "learning", "provisional", "quiz", "quiz")
        assert _count(conn, "study_known_history") == 1
        assert not set_known(
            conn, USER_A, ids["concept"], "learning", "provisional", "quiz", "quiz"
        )
        assert _count(conn, "study_known_history") == 1


def test_lower_request_is_ignored_without_cold_test(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["concept"], "known", "confirmed", "quiz", "quiz")
        changed = set_known(conn, USER_A, ids["concept"], "learning", "provisional", "user", "user")
        assert not changed
        known = get_known(conn, USER_A, ids["concept"])
        assert known is not None
        assert (known.state, known.confidence) == ("known", "confirmed")
        assert _count(conn, "study_known_history") == 1


def test_cold_test_reason_lowers_with_history_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["concept"], "known", "confirmed", "quiz", "quiz")
        changed = set_known(
            conn, USER_A, ids["concept"], "learning", "provisional", "cold_test", COLD_TEST_REASON
        )
        assert changed
        known = get_known(conn, USER_A, ids["concept"])
        assert known is not None
        assert (known.state, known.confidence) == ("learning", "provisional")
        last = conn.execute(
            "SELECT from_state, to_state, reason FROM study_known_history ORDER BY id DESC LIMIT 1"
        ).fetchone()
        assert last == ("known", "learning", COLD_TEST_REASON)


def test_failed_answer_reason_lowers_with_history_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["concept"], "known", "confirmed", "quiz", "quiz")
        changed = set_known(
            conn, USER_A, ids["concept"], "learning", "provisional", None, FAILED_ANSWER_REASON
        )
        assert changed
        known = get_known(conn, USER_A, ids["concept"])
        assert known is not None
        assert (known.state, known.confidence) == ("learning", "provisional")
        last = conn.execute(
            "SELECT from_state, to_state, reason FROM study_known_history ORDER BY id DESC LIMIT 1"
        ).fetchone()
        assert last == ("known", "learning", FAILED_ANSWER_REASON)


def test_lower_after_failed_answer_keeps_confidence_and_basis(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["concept"], "known", "built", "build", "quiz")
        changed = lower_after_failed_answer(
            conn, USER_A, ids["concept"], FAILED_ANSWER_REASON, None
        )
        assert changed
        known = get_known(conn, USER_A, ids["concept"])
        assert known is not None
        assert (known.state, known.confidence, known.basis) == ("learning", "built", "build")
        assert _count(conn, "study_known_history") == 2


@pytest.mark.parametrize("state", ["new", "learning"], ids=["new", "learning"])
def test_lower_after_failed_answer_leaves_a_non_known_concept_alone(
    db: ScratchDatabase, state: str
) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        if state == "learning":
            set_known(conn, USER_A, ids["concept"], "learning", "provisional", None, "quiz")
        changed = lower_after_failed_answer(
            conn, USER_A, ids["concept"], FAILED_ANSWER_REASON, None
        )
        assert not changed
        known = get_known(conn, USER_A, ids["concept"])
    if state == "new":
        assert known is None
    else:
        assert known is not None and known.state == "learning"


def test_lower_after_failed_answer_leaves_an_unset_concept_alone(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        changed = lower_after_failed_answer(conn, USER_A, ids["concept"], COLD_TEST_REASON, None)
        assert not changed
        assert _count(conn, "study_known_history") == 0


def test_lower_after_failed_answer_refuses_a_reason_that_does_not_lower(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        with pytest.raises(ValueError, match="does not lower"):
            lower_after_failed_answer(conn, USER_A, ids["concept"], "quiz", None)


def test_cold_test_after_merge_lowers_row_written_under_merged_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["other"], "known", "confirmed", "quiz", "quiz")
        conn.execute(
            "UPDATE kg_concepts SET merged_into = %s WHERE id = %s",
            (ids["concept"], ids["other"]),
        )
        changed = set_known(
            conn, USER_A, ids["concept"], "learning", "provisional", "cold_test", COLD_TEST_REASON
        )
        assert changed
        known = get_known(conn, USER_A, ids["concept"])
        assert known is not None
        assert (known.state, known.confidence) == ("learning", "provisional")
        assert [row.concept_id for row in known_for_user(conn, USER_A)] == [ids["concept"]]
        last = conn.execute(
            "SELECT from_state, to_state, reason FROM study_known_history ORDER BY id DESC LIMIT 1"
        ).fetchone()
        assert last == ("known", "learning", COLD_TEST_REASON)


def test_cold_test_after_merge_records_history_for_deleted_merged_row(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["other"], "known", "confirmed", "quiz", "quiz")
        conn.execute(
            "UPDATE kg_concepts SET merged_into = %s WHERE id = %s",
            (ids["concept"], ids["other"]),
        )
        set_known(
            conn, USER_A, ids["concept"], "learning", "provisional", "cold_test", COLD_TEST_REASON
        )
        rows = conn.execute(
            "SELECT from_state, to_state, reason FROM study_known_history "
            "WHERE concept_id = %s ORDER BY id",
            (ids["other"],),
        ).fetchall()
        assert rows[-1] == ("known", "learning", COLD_TEST_REASON)


def test_failed_answer_after_merge_lowers_stale_row_under_merged_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["other"], "known", "confirmed", "quiz", "quiz")
        conn.execute(
            "UPDATE kg_concepts SET merged_into = %s WHERE id = %s",
            (ids["concept"], ids["other"]),
        )
        changed = lower_after_failed_answer(
            conn, USER_A, ids["concept"], FAILED_ANSWER_REASON, None
        )
        assert changed
        known = get_known(conn, USER_A, ids["concept"])
        assert known is not None
        assert (known.state, known.confidence) == ("learning", "confirmed")
        stale_states = conn.execute(
            "SELECT state FROM study_known WHERE user_id = %s AND concept_id = %s",
            (USER_A, ids["other"]),
        ).fetchall()
        assert stale_states == []
        last = conn.execute(
            "SELECT from_state, to_state, reason FROM study_known_history "
            "WHERE concept_id = %s ORDER BY id DESC LIMIT 1",
            (ids["other"],),
        ).fetchone()
        assert last == ("known", "learning", FAILED_ANSWER_REASON)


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


def test_set_known_takes_per_user_advisory_lock_before_first_insert(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        recorder = _StatementRecorder(conn)
        recording_conn = cast("psycopg.Connection[Any]", recorder)
        set_known(recording_conn, USER_A, ids["concept"], "learning", "provisional", "quiz", "quiz")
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
        assert insert_at, "set_known on a first change must insert a study_known row"
        assert lock_at[0] < insert_at[0]


def test_merged_concept_resolves_on_write_and_read(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        conn.execute(
            "UPDATE kg_concepts SET merged_into = %s WHERE id = %s",
            (ids["concept"], ids["other"]),
        )
        set_known(conn, USER_A, ids["other"], "learning", "provisional", "quiz", "quiz")
        rows = known_for_user(conn, USER_A)
        assert [row.concept_id for row in rows] == [ids["concept"]]
        via_merged = get_known(conn, USER_A, ids["other"])
        assert via_merged is not None and via_merged.concept_id == ids["concept"]


def test_known_row_written_before_merge_resolves_in_known_for_user(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["concept"], "learning", "provisional", "quiz", "quiz")
        conn.execute(
            "UPDATE kg_concepts SET merged_into = %s WHERE id = %s",
            (ids["other"], ids["concept"]),
        )
        rows = known_for_user(conn, USER_A)
        assert [row.concept_id for row in rows] == [ids["other"]]
        via_merged = get_known(conn, USER_A, ids["concept"])
        assert via_merged is not None and via_merged.concept_id == ids["other"]
        assert via_merged.state == rows[0].state


def test_lower_request_after_merge_is_ignored_for_row_under_merged_id(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["other"], "known", "confirmed", "quiz", "quiz")
        conn.execute(
            "UPDATE kg_concepts SET merged_into = %s WHERE id = %s",
            (ids["concept"], ids["other"]),
        )
        changed = set_known(conn, USER_A, ids["concept"], "learning", "provisional", "q", "quiz")
        assert not changed
        assert _count(conn, "study_known_history") == 1
        known = get_known(conn, USER_A, ids["concept"])
        assert known is not None
        assert (known.state, known.confidence) == ("known", "confirmed")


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
                set_known(conn, USER_A, ids["concept"], "learning", "provisional", "quiz", "quiz")
                raise RuntimeError("abort")
        assert _count(conn, "study_attempts") == 0
        assert _count(conn, "study_known") == 0
        assert _count(conn, "study_known_history") == 0
        assert _count(conn, "study_point_state") == 0


def test_user_isolation_user_b_never_reads_or_changes_user_a(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        set_known(conn, USER_A, ids["concept"], "known", "confirmed", "quiz", "quiz")
        write_attempt(conn, _attempt(ids, "correct", 0))
        assert get_known(conn, USER_B, ids["concept"]) is None
        assert known_for_user(conn, USER_B) == []
        set_known(conn, USER_B, ids["concept"], "new", "provisional", None, "user")
        known_a = get_known(conn, USER_A, ids["concept"])
        assert known_a is not None and known_a.state == "known"
        assert attempts_for_point(conn, USER_B, ids["point"]) == []
        assert len(attempts_for_point(conn, USER_A, ids["point"])) == 1
