"""Migration 0044 adds quiz_question.point_id, nullable, and its down file drops only that column.

Against a real Postgres. Existing rows are kept with point_id NULL, and up, down, up runs clean.
"""

from __future__ import annotations

from typing import Any

import psycopg
from kata_core.storage.provision import migrate, rollback
from kata_core.storage.quiz import put_source
from support.migration_versions import versions_from
from support.scratch_db import ScratchDatabase

TABLE = "quiz_question"
VERSION = "0044_quiz_question_point"
LATER = "0045_course_lessons"
# This migration and every later one, oldest first.
CHAIN = versions_from(VERSION)
LICENCE = "CC0 (https://creativecommons.org/publicdomain/zero/1.0/)"


def _columns(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = %s",
            (TABLE,),
        ).fetchall()
    return {row[0] for row in rows}


def _point_column(db: ScratchDatabase) -> tuple[str, str]:
    """(data_type, is_nullable) of point_id."""
    with db.connect() as conn:
        row = conn.execute(
            "SELECT data_type, is_nullable FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = %s AND column_name = 'point_id'",
            (TABLE,),
        ).fetchone()
    assert row is not None
    return row[0], row[1]


def _point_foreign_key(db: ScratchDatabase) -> tuple[str, str] | None:
    """(referenced table, ON DELETE action code) of the foreign key on point_id; 'n' is SET NULL."""
    with db.connect() as conn:
        row = conn.execute(
            "SELECT c.confrelid::regclass::text, c.confdeltype FROM pg_constraint c "
            "JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey) "
            "WHERE c.conrelid = %s::regclass AND c.contype = 'f' AND a.attname = 'point_id'",
            (TABLE,),
        ).fetchone()
    return None if row is None else (row[0], row[1])


def _source(conn: psycopg.Connection[Any], digit: str) -> int:
    return put_source(conn, f"https://example.com/{digit}", 1, LICENCE, None, digit * 64)


def _rollback_0044(db: ScratchDatabase) -> None:
    # 0045 is applied after 0044, so it is reverted first.
    with db.connect() as conn:
        assert rollback(conn) == LATER
    with db.connect() as conn:
        assert rollback(conn) == VERSION


def test_migration_0044_adds_nullable_point_id_referencing_kg_points(db: ScratchDatabase) -> None:
    # The db fixture has already applied every migration, 0044 included.
    assert _point_column(db) == ("bigint", "YES")
    # ON DELETE SET NULL is 'n' in pg_constraint.confdeltype.
    assert _point_foreign_key(db) == ("kg_points", "n")


def test_migration_0044_down_drops_only_point_id(db: ScratchDatabase) -> None:
    columns_before = _columns(db)
    _rollback_0044(db)
    assert columns_before - _columns(db) == {"point_id"}
    assert _point_foreign_key(db) is None
    with db.connect() as conn:
        assert migrate(conn) == CHAIN
    assert _columns(db) == columns_before


def test_existing_question_rows_are_kept_with_null_point_id(db: ScratchDatabase) -> None:
    _rollback_0044(db)
    with db.connect() as conn:
        source = _source(conn, "d")
        conn.execute(
            "INSERT INTO quiz_question (source_id, question, choices, answer_index, quote) "
            "VALUES (%s, 'Q4', '[\"a\", \"b\"]', 0, NULL)",
            (source,),
        )
    with db.connect() as conn:
        assert migrate(conn) == CHAIN
    with db.connect() as conn:
        rows = conn.execute(f"SELECT question, point_id FROM {TABLE} ORDER BY id").fetchall()
    assert rows == [("Q4", None)]


def test_up_down_up_runs_clean(db: ScratchDatabase) -> None:
    _rollback_0044(db)
    with db.connect() as conn:
        assert migrate(conn) == CHAIN
    _rollback_0044(db)
    with db.connect() as conn:
        assert migrate(conn) == CHAIN
    assert _point_column(db) == ("bigint", "YES")
