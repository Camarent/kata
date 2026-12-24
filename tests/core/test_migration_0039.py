"""Migration 0039 adds scan_block_concepts.word against a real Postgres: old rows read NULL, rollback keeps rows."""

from __future__ import annotations

from typing import Any

import psycopg
from kata_core.storage.provision import migrate, rollback
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.migration_versions import versions_from
from support.scratch_db import ScratchDatabase

TABLE = "scan_block_concepts"
VERSION = "0039_scan_block_word"
# This migration and every later one, oldest first.
CHAIN = versions_from(VERSION)
PAGE = "https://example.com/a"
BLOCK = "hash-1"


def _columns(db: ScratchDatabase, table: str) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = %s",
            (table,),
        ).fetchall()
    return {row[0] for row in rows}


def _seed_block_row(conn: psycopg.Connection[Any]) -> None:
    """Insert one remembered concept without a word, as a row written before 0039 looks."""
    user = conn.execute("INSERT INTO users (name) VALUES ('alice') RETURNING id").fetchone()
    assert user is not None
    category = ensure_category(conn, "migration-0039-tests")
    topic = ensure_topic(conn, category, "Python", owner_user_id=None)
    concept = conn.execute(
        "INSERT INTO concepts (topic_id, label) VALUES (%s, 'Generators') RETURNING id",
        (topic,),
    ).fetchone()
    assert concept is not None
    conn.execute(
        "INSERT INTO scan_block_concepts (user_id, page_key, block_hash, concept_id) "
        "VALUES (%s, %s, %s, %s)",
        (user[0], PAGE, BLOCK, concept[0]),
    )


def test_migration_0039_adds_word_column(db: ScratchDatabase) -> None:
    # The db fixture has already applied every migration, 0039 included.
    assert "word" in _columns(db, TABLE)


def test_migration_0039_old_row_reads_null_word(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        for version in reversed(CHAIN):
            assert rollback(conn) == version
    with db.connect() as conn:
        _seed_block_row(conn)
    with db.connect() as conn:
        assert migrate(conn) == CHAIN
    with db.connect() as conn:
        row = conn.execute(f"SELECT block_hash, word FROM {TABLE}").fetchall()
    assert row == [(BLOCK, None)]


def test_migration_0039_rollback_drops_column_and_keeps_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _seed_block_row(conn)
    with db.connect() as conn:
        for version in reversed(CHAIN):
            assert rollback(conn) == version
    assert "word" not in _columns(db, TABLE)
    with db.connect() as conn:
        assert conn.execute(f"SELECT block_hash FROM {TABLE}").fetchall() == [(BLOCK,)]


def test_migration_0039_reapply_is_a_no_op(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert migrate(conn) == []
    assert "word" in _columns(db, TABLE)
