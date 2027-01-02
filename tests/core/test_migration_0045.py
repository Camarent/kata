"""Migration 0045 adds the path courses and the lesson tables, and its down file drops only what it added.

Against a real Postgres. Existing course rows read kind 'drill' and keep their data; up, down, up runs clean.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.storage.provision import migrate, rollback
from support.scratch_db import ScratchDatabase

VERSION = "0045_course_lessons"
# Columns 0045 adds to course. The down file drops exactly these.
COURSE_ADDED = {"kind", "goal_id", "outline_accepted_at"}


def _rollback_0045(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert rollback(conn) == VERSION


def _migrate(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert migrate(conn) == [VERSION]


def _scalar(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()) -> Any:
    row = conn.execute(sql, params).fetchone()
    assert row is not None
    return row[0]


def _user(conn: psycopg.Connection[Any]) -> int:
    return int(_scalar(conn, "INSERT INTO users (name) VALUES ('learner') RETURNING id"))


def _goal(conn: psycopg.Connection[Any], user: int) -> int:
    track = _scalar(
        conn,
        "INSERT INTO track (user_id, name, deadline, priority) "
        "VALUES (%s, 'closures', '2030-01-01', 1) RETURNING id",
        (user,),
    )
    return int(
        _scalar(
            conn,
            "INSERT INTO track_goal (track_id, name) VALUES (%s, 'closures goal') RETURNING id",
            (track,),
        )
    )


def _course(
    conn: psycopg.Connection[Any], user: int, title: str, kind: str = "drill", goal: int | None = None
) -> int:
    return int(
        _scalar(
            conn,
            "INSERT INTO course (user_id, title, status, kind, goal_id) "
            "VALUES (%s, %s, 'queued', %s, %s) RETURNING id",
            (user, title, kind, goal),
        )
    )


def _lesson(conn: psycopg.Connection[Any], course: int, position: int, title: str) -> int:
    return int(
        _scalar(
            conn,
            "INSERT INTO course_lesson (course_id, position, title) VALUES (%s, %s, %s) RETURNING id",
            (course, position, title),
        )
    )


def _course_columns(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = 'course'"
        ).fetchall()
    return {row[0] for row in rows}


def _table_exists(db: ScratchDatabase, name: str) -> bool:
    with db.connect() as conn:
        return _scalar(conn, "SELECT to_regclass(%s) IS NOT NULL", (name,)) is True


def _path_index_exists(db: ScratchDatabase) -> bool:
    with db.connect() as conn:
        return _scalar(
            conn, "SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'course_path_goal_uidx')"
        ) is True


def test_up_adds_kind_goal_and_outline_columns(db: ScratchDatabase) -> None:
    # The db fixture has already applied every migration, 0045 included.
    assert COURSE_ADDED <= _course_columns(db)
    assert _table_exists(db, "course_lesson")
    assert _table_exists(db, "course_lesson_answer")
    assert _path_index_exists(db)


def test_second_path_for_one_goal_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn)
        goal = _goal(conn, user)
        _course(conn, user, "Closures path", kind="path", goal=goal)
    with db.connect() as conn:
        with pytest.raises(psycopg.errors.UniqueViolation):
            _course(conn, user, "Closures path again", kind="path", goal=goal)
        conn.rollback()


def test_two_drill_courses_are_not_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn)
        goal = _goal(conn, user)
        _course(conn, user, "Drill one", goal=goal)
        _course(conn, user, "Drill two", goal=goal)
        assert _scalar(conn, "SELECT count(*) FROM course WHERE kind = 'drill'") == 2


def test_two_lessons_can_swap_positions_in_one_transaction(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn)
        course = _course(conn, user, "Path", kind="path")
        first = _lesson(conn, course, 0, "first")
        second = _lesson(conn, course, 1, "second")
    with db.connect() as conn:
        with conn.transaction():
            conn.execute("UPDATE course_lesson SET position = 1 WHERE id = %s", (first,))
            conn.execute("UPDATE course_lesson SET position = 0 WHERE id = %s", (second,))
    with db.connect() as conn:
        rows = conn.execute("SELECT title, position FROM course_lesson ORDER BY position").fetchall()
    assert rows == [("second", 0), ("first", 1)]


def test_second_answer_for_one_question_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn)
        lesson = _lesson(conn, _course(conn, user, "Path", kind="path"), 0, "only")
        conn.execute(
            "INSERT INTO course_lesson_answer (lesson_id, question_index, choice, correct) "
            "VALUES (%s, 0, 1, true)",
            (lesson,),
        )
    with db.connect() as conn:
        with pytest.raises(psycopg.errors.UniqueViolation):
            conn.execute(
                "INSERT INTO course_lesson_answer (lesson_id, question_index, choice, correct) "
                "VALUES (%s, 0, 2, false)",
                (lesson,),
            )
        conn.rollback()


def _pre_0045_snapshot(db: ScratchDatabase) -> list[list[tuple[Any, ...]]]:
    with db.connect() as conn:
        return [
            conn.execute("SELECT id, user_id, title, status FROM course ORDER BY id").fetchall(),
            conn.execute(
                "SELECT course_id, path, content FROM course_file ORDER BY course_id, path"
            ).fetchall(),
            conn.execute(
                "SELECT course_id, user_id, revision, doc FROM trainer_progress_doc ORDER BY course_id"
            ).fetchall(),
        ]


def test_rows_written_before_the_migration_are_unchanged_and_read_drill(db: ScratchDatabase) -> None:
    _rollback_0045(db)
    with db.connect() as conn:
        user = _user(conn)
        course = int(
            _scalar(
                conn,
                "INSERT INTO course (user_id, title, status) VALUES (%s, 'Old course', 'ready') "
                "RETURNING id",
                (user,),
            )
        )
        conn.execute(
            "INSERT INTO course_file (course_id, path, content) VALUES (%s, 'lesson.md', 'text')",
            (course,),
        )
        conn.execute(
            "INSERT INTO trainer_progress_doc (course_id, user_id, revision, doc) "
            "VALUES (%s, %s, 1, '{\"done\": []}'::jsonb)",
            (course, user),
        )
    before = _pre_0045_snapshot(db)
    _migrate(db)
    assert _pre_0045_snapshot(db) == before
    with db.connect() as conn:
        assert conn.execute("SELECT kind FROM course").fetchall() == [("drill",)]


def test_deleting_a_goal_keeps_its_path_course_with_null_goal(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn)
        goal = _goal(conn, user)
        path = _course(conn, user, "Closures path", kind="path", goal=goal)
        conn.execute("DELETE FROM track_goal WHERE id = %s", (goal,))
    with db.connect() as conn:
        row = conn.execute("SELECT kind, goal_id FROM course WHERE id = %s", (path,)).fetchone()
    assert row == ("path", None)


def test_deleting_a_course_removes_its_lessons_and_answers(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn)
        course = _course(conn, user, "Path", kind="path")
        lesson = _lesson(conn, course, 0, "only")
        conn.execute(
            "INSERT INTO course_lesson_answer (lesson_id, question_index, choice, correct) "
            "VALUES (%s, 0, 1, true)",
            (lesson,),
        )
        conn.execute("DELETE FROM course WHERE id = %s", (course,))
    with db.connect() as conn:
        assert _scalar(conn, "SELECT count(*) FROM course_lesson") == 0
        assert _scalar(conn, "SELECT count(*) FROM course_lesson_answer") == 0


def test_down_drops_only_what_0045_added(db: ScratchDatabase) -> None:
    columns_before = _course_columns(db)
    _rollback_0045(db)
    assert columns_before - _course_columns(db) == COURSE_ADDED
    assert not _table_exists(db, "course_lesson")
    assert not _table_exists(db, "course_lesson_answer")
    assert not _path_index_exists(db)
    for kept in ("course", "course_file", "trainer_progress_doc"):
        assert _table_exists(db, kept)


def test_up_down_up_runs_clean(db: ScratchDatabase) -> None:
    _rollback_0045(db)
    _migrate(db)
    _rollback_0045(db)
    _migrate(db)
    assert COURSE_ADDED <= _course_columns(db)
    assert _table_exists(db, "course_lesson_answer")
