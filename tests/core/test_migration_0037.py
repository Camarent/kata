"""Migration 0037 adds concept matching columns and kg_match_questions against a real Postgres."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.storage.provision import migrate, rollback
from support.scratch_db import ScratchDatabase, close_scratch_database, open_scratch_database_at

VERSION = "0037_concept_matching"
# The database stops at VERSION, so the only migration to roll back and reapply is VERSION.
CHAIN = [VERSION]


@pytest.fixture
def db(cfg: Config) -> Iterator[ScratchDatabase]:
    """A scratch database migrated up to VERSION only; later migrations cannot change its schema."""
    database = open_scratch_database_at(cfg, VERSION)
    yield database
    close_scratch_database(database)


QUESTIONS = "kg_match_questions"
NEW_COLUMNS = {
    "kg_aliases": {"source_id", "kind"},
    "kg_edges": {"quote", "model", "prompt_version", "status"},
    "kg_merges": {"quote", "model", "prompt_version"},
}


def _tables(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
        ).fetchall()
    return {row[0] for row in rows}


def _columns(db: ScratchDatabase, table: str) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = %s",
            (table,),
        ).fetchall()
    return {row[0] for row in rows}


def _seed_concepts(conn: psycopg.Connection[Any]) -> tuple[int, int]:
    """Insert two concepts and return their ids."""
    first = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Cell', 'cell') RETURNING id"
    ).fetchone()
    second = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Membrane', 'membrane') RETURNING id"
    ).fetchone()
    assert first is not None and second is not None
    return int(first[0]), int(second[0])


def test_migration_0037_adds_new_columns_to_existing_tables(db: ScratchDatabase) -> None:
    for table, names in NEW_COLUMNS.items():
        assert names <= _columns(db, table), table


def test_migration_0037_creates_match_questions_table(db: ScratchDatabase) -> None:
    assert QUESTIONS in _tables(db)
    expected = {
        "id",
        "from_concept_id",
        "to_concept_id",
        "answer",
        "quote",
        "model",
        "prompt_version",
        "state",
        "created_at",
    }
    assert _columns(db, QUESTIONS) == expected


def test_migration_0037_old_rows_get_defaults(db: ScratchDatabase) -> None:
    # Rows written before 0037 need no new value: scan name, auto edge, no provenance.
    with db.connect() as conn:
        first, second = _seed_concepts(conn)
        conn.execute(
            "INSERT INTO kg_aliases (concept_id, alias, norm_alias) VALUES (%s, 'Cell', 'cell')",
            (first,),
        )
        conn.execute(
            "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) VALUES (%s, %s, 'part_of')",
            (second, first),
        )
        alias = conn.execute("SELECT kind, source_id FROM kg_aliases").fetchone()
        edge = conn.execute("SELECT status, quote FROM kg_edges").fetchone()
    assert alias == ("scan", None)
    assert edge == ("auto", None)


ANSWERS = ["same", "example_of", "part_of", "requires", "related"]
STATES = ["open", "accepted", "rejected"]


@pytest.mark.parametrize("answer", ANSWERS)
def test_match_question_accepts_every_answer(db: ScratchDatabase, answer: str) -> None:
    with db.connect() as conn:
        first, second = _seed_concepts(conn)
        conn.execute(
            "INSERT INTO kg_match_questions (from_concept_id, to_concept_id, answer) "
            "VALUES (%s, %s, %s)",
            (first, second, answer),
        )
        row = conn.execute("SELECT answer FROM kg_match_questions").fetchone()
    assert row == (answer,)


@pytest.mark.parametrize("state", STATES)
def test_match_question_accepts_every_state(db: ScratchDatabase, state: str) -> None:
    with db.connect() as conn:
        first, second = _seed_concepts(conn)
        conn.execute(
            "INSERT INTO kg_match_questions (from_concept_id, to_concept_id, answer, state) "
            "VALUES (%s, %s, 'same', %s)",
            (first, second, state),
        )
        row = conn.execute("SELECT state FROM kg_match_questions").fetchone()
    assert row == (state,)


def test_match_question_refuses_unknown_answer(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        first, second = _seed_concepts(conn)
        with pytest.raises(psycopg.errors.CheckViolation):
            conn.execute(
                "INSERT INTO kg_match_questions (from_concept_id, to_concept_id, answer) "
                "VALUES (%s, %s, 'new')",
                (first, second),
            )


def test_match_question_refuses_unknown_state(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        first, second = _seed_concepts(conn)
        with pytest.raises(psycopg.errors.CheckViolation):
            conn.execute(
                "INSERT INTO kg_match_questions (from_concept_id, to_concept_id, answer, state) "
                "VALUES (%s, %s, 'same', 'pending')",
                (first, second),
            )


def test_match_question_refuses_second_question_for_same_pair(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        first, second = _seed_concepts(conn)
        conn.execute(
            "INSERT INTO kg_match_questions (from_concept_id, to_concept_id, answer) "
            "VALUES (%s, %s, 'related')",
            (first, second),
        )
        with pytest.raises(psycopg.errors.UniqueViolation):
            conn.execute(
                "INSERT INTO kg_match_questions (from_concept_id, to_concept_id, answer) "
                "VALUES (%s, %s, 'same')",
                (first, second),
            )


def test_migration_0037_rollback_keeps_old_rows_and_reapply_restores_columns(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        first, second = _seed_concepts(conn)
        conn.execute(
            "INSERT INTO kg_aliases (concept_id, alias, norm_alias) VALUES (%s, 'Cell', 'cell')",
            (first,),
        )
        conn.execute(
            "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) VALUES (%s, %s, 'part_of')",
            (second, first),
        )

    with db.connect() as conn:
        # Revert VERSION, the only migration this database has on top of 0036.
        for version in reversed(CHAIN):
            assert rollback(conn, db.migrations_dir) == version

    assert QUESTIONS not in _tables(db)
    for table, names in NEW_COLUMNS.items():
        assert not names & _columns(db, table), table
    with db.connect() as conn:
        assert conn.execute("SELECT alias FROM kg_aliases").fetchall() == [("Cell",)]
        assert conn.execute("SELECT kind FROM kg_edges").fetchall() == [("part_of",)]

    with db.connect() as conn:
        assert migrate(conn, db.migrations_dir) == CHAIN

    for table, names in NEW_COLUMNS.items():
        assert names <= _columns(db, table), table
    assert QUESTIONS in _tables(db)
    with db.connect() as conn:
        assert conn.execute("SELECT alias, kind FROM kg_aliases").fetchall() == [("Cell", "scan")]


def test_migration_0037_reapply_is_a_no_op(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert migrate(conn, db.migrations_dir) == []
    assert QUESTIONS in _tables(db)
