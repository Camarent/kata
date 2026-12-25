"""Migration 0040 adds quiz_question.owner_user_id and its backfill, against a real Postgres.

An old row gets an owner only when exactly one user asked for its source. Rollback restores the old key.
"""

from __future__ import annotations

import json
from typing import Any

import psycopg
from kata_core.jobs.queue import enqueue
from kata_core.quiz.job_kinds import QUIZ_GENERATE_KIND
from kata_core.storage.provision import migrate, rollback
from kata_core.storage.quiz import put_source
from kata_core.storage.users import create_user
from psycopg.types.json import Jsonb
from support.migration_versions import versions_from
from support.scratch_db import ScratchDatabase

TABLE = "quiz_question"
VERSION = "0040_quiz_question_owner"
NEW_KEY = "quiz_question_source_owner_question_key"
OLD_KEY = "quiz_question_source_id_question_key"
# This migration and every later one, oldest first.
CHAIN = versions_from(VERSION)
LICENCE = "CC0 (https://creativecommons.org/publicdomain/zero/1.0/)"


def _constraints(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT conname FROM pg_constraint WHERE conrelid = %s::regclass AND contype = 'u'",
            (TABLE,),
        ).fetchall()
    return {row[0] for row in rows}


def _columns(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = %s",
            (TABLE,),
        ).fetchall()
    return {row[0] for row in rows}


def _source(conn: psycopg.Connection[Any], digit: str) -> int:
    return put_source(conn, f"https://example.com/{digit}", 1, LICENCE, None, digit * 64)


def _insert_old_question(conn: psycopg.Connection[Any], source_id: int, question: str) -> int:
    """Insert one question row as it looks before 0040 (no owner column yet)."""
    row = conn.execute(
        "INSERT INTO quiz_question (source_id, question, choices, answer_index, quote) "
        "VALUES (%s, %s, %s, 0, NULL) RETURNING id",
        (source_id, question, Jsonb(["a", "b"])),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _rollback_before_0040(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        for version in reversed(CHAIN):
            assert rollback(conn) == version


def _owners_after_migrate(db: ScratchDatabase) -> list[tuple[str, int | None]]:
    with db.connect() as conn:
        assert migrate(conn) == CHAIN
    with db.connect() as conn:
        rows = conn.execute(f"SELECT question, owner_user_id FROM {TABLE} ORDER BY id").fetchall()
    return [(row[0], row[1]) for row in rows]


def test_migration_0040_adds_owner_column_and_new_key(db: ScratchDatabase) -> None:
    # The db fixture has already applied every migration, 0040 included.
    assert "owner_user_id" in _columns(db)
    assert NEW_KEY in _constraints(db)
    assert OLD_KEY not in _constraints(db)


def test_backfill_gives_owner_when_one_user_asked_for_the_source(db: ScratchDatabase) -> None:
    _rollback_before_0040(db)
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        source = _source(conn, "a")
        _insert_old_question(conn, source, "Q1")
        enqueue(conn, alice, json.dumps({"source_id": source}), kind=QUIZ_GENERATE_KIND)
    assert _owners_after_migrate(db) == [("Q1", _owner_of(db, "alice"))]


def test_backfill_leaves_null_when_two_users_asked_for_the_source(db: ScratchDatabase) -> None:
    _rollback_before_0040(db)
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        bob = create_user(conn, "bob")
        source = _source(conn, "b")
        _insert_old_question(conn, source, "Q2")
        enqueue(conn, alice, json.dumps({"source_id": source}), kind=QUIZ_GENERATE_KIND)
        enqueue(conn, bob, json.dumps({"source_id": source}), kind=QUIZ_GENERATE_KIND)
    assert _owners_after_migrate(db) == [("Q2", None)]


def test_backfill_leaves_null_when_no_job_names_the_source(db: ScratchDatabase) -> None:
    _rollback_before_0040(db)
    with db.connect() as conn:
        create_user(conn, "carol")
        source = _source(conn, "c")
        _insert_old_question(conn, source, "Q3")
    assert _owners_after_migrate(db) == [("Q3", None)]


def test_backfill_reads_only_quiz_generate_payloads(db: ScratchDatabase) -> None:
    # A job of another kind with a payload that is not JSON must not break the migration.
    _rollback_before_0040(db)
    with db.connect() as conn:
        alice = create_user(conn, "dave")
        source = _source(conn, "d")
        _insert_old_question(conn, source, "Q4")
        enqueue(conn, alice, "not json", kind="tag")
        # A second user's job of another kind names the source: it must not count as an asker.
        other = create_user(conn, "eve")
        enqueue(conn, other, json.dumps({"source_id": source}), kind="tag")
        enqueue(conn, alice, json.dumps({"source_id": source}), kind=QUIZ_GENERATE_KIND)
    assert _owners_after_migrate(db) == [("Q4", _owner_of(db, "dave"))]


def test_backfill_gives_owner_when_the_quiz_generate_payload_holds_a_nul_byte(
    db: ScratchDatabase,
) -> None:
    # json.dumps writes the NUL as \u0000; jsonb cannot hold that, so the head must be read as text.
    _rollback_before_0040(db)
    with db.connect() as conn:
        alice = create_user(conn, "nul-alice")
        source = _source(conn, "f")
        _insert_old_question(conn, source, "Q6")
        payload = json.dumps({"source_id": source, "text": "a\x00b"})
        enqueue(conn, alice, payload, kind=QUIZ_GENERATE_KIND)
    assert _owners_after_migrate(db) == [("Q6", _owner_of(db, "nul-alice"))]


def test_backfill_leaves_null_when_a_quiz_generate_payload_is_not_json(db: ScratchDatabase) -> None:
    # POST /jobs accepted this kind before WORKER_ONLY_KINDS, so an old database may hold it.
    _rollback_before_0040(db)
    with db.connect() as conn:
        alice = create_user(conn, "junk-alice")
        source = _source(conn, "g")
        _insert_old_question(conn, source, "Q7")
        enqueue(conn, alice, "not json", kind=QUIZ_GENERATE_KIND)
    assert _owners_after_migrate(db) == [("Q7", None)]


def test_backfill_leaves_null_when_a_quiz_generate_source_id_overflows_bigint(
    db: ScratchDatabase,
) -> None:
    _rollback_before_0040(db)
    with db.connect() as conn:
        alice = create_user(conn, "big-alice")
        source = _source(conn, "h")
        _insert_old_question(conn, source, "Q8")
        enqueue(conn, alice, '{"source_id": 99999999999999999999}', kind=QUIZ_GENERATE_KIND)
    assert _owners_after_migrate(db) == [("Q8", None)]


def test_rollback_keeps_the_lowest_id_of_each_source_and_question(db: ScratchDatabase) -> None:
    # Two owners may hold the same question; the old key allows one row per (source, question).
    with db.connect() as conn:
        alice = create_user(conn, "erin")
        bob = create_user(conn, "frank")
        source = _source(conn, "e")
        first = _insert_old_question(conn, source, "Q5")
        conn.execute("UPDATE quiz_question SET owner_user_id = %s WHERE id = %s", (alice, first))
        second = conn.execute(
            "INSERT INTO quiz_question "
            "(source_id, question, choices, answer_index, quote, owner_user_id) "
            "VALUES (%s, 'Q5', %s, 0, NULL, %s) RETURNING id",
            (source, Jsonb(["a", "b"]), bob),
        ).fetchone()
        assert second is not None
    _rollback_before_0040(db)
    with db.connect() as conn:
        kept = conn.execute(f"SELECT id FROM {TABLE} ORDER BY id").fetchall()
    assert kept == [(first,)]
    assert OLD_KEY in _constraints(db)
    assert "owner_user_id" not in _columns(db)


def _owner_of(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (name,)).fetchone()
    assert row is not None
    return int(row[0])
