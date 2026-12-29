"""The pooled scratch database is emptied between acquisitions and rebuilt after a schema change."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from kata_core.config import Config
from kata_core.storage.provision import MIGRATIONS_TABLE, connect
from psycopg import sql
from support.scratch_db import (
    ScratchDatabase,
    _database_exists,
    acquire_pooled_database,
    drop_pooled_database,
    release_pooled_database,
)


@pytest.fixture
def pool(cfg: Config) -> Iterator[Config]:
    """Start with no pooled database, so each test sees the build; drop the one it left."""
    drop_pooled_database(cfg)
    yield cfg
    drop_pooled_database(cfg)


def _insert_user(database: ScratchDatabase, name: str) -> int:
    with database.connect() as conn:
        row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _count_users(database: ScratchDatabase) -> int:
    with database.connect() as conn:
        return int(conn.execute("SELECT count(*) FROM users").fetchone()[0])


def test_row_written_in_one_acquisition_is_gone_in_the_next(pool: Config) -> None:
    first = acquire_pooled_database(pool)
    _insert_user(first, "written")
    release_pooled_database(first)

    second = acquire_pooled_database(pool)
    try:
        assert second.name == first.name
        assert _count_users(second) == 0
    finally:
        release_pooled_database(second)


def test_serial_id_restarts_at_one_after_release_and_after_rolled_back_insert(pool: Config) -> None:
    first = acquire_pooled_database(pool)
    assert _insert_user(first, "kept") == 1
    release_pooled_database(first)

    # Only a rolled-back insert: no row survives, so the sequence reset is the only thing that
    # can bring the id back to 1.
    rolled_back = acquire_pooled_database(pool)
    conn = rolled_back.connect()
    conn.execute("INSERT INTO users (name) VALUES ('rolled back')")
    conn.rollback()
    release_pooled_database(rolled_back)

    third = acquire_pooled_database(pool)
    try:
        assert _count_users(third) == 0
        assert _insert_user(third, "after") == 1
    finally:
        release_pooled_database(third)


@pytest.mark.parametrize(
    ("change", "probe_query"),
    [
        pytest.param(
            "ALTER TABLE users ADD COLUMN probe_note text",
            "SELECT count(*) FROM information_schema.columns"
            " WHERE table_name = 'users' AND column_name = 'probe_note'",
            id="column",
        ),
        pytest.param(
            "CREATE TABLE probe_table (id integer)",
            "SELECT count(*) FROM pg_tables WHERE tablename = 'probe_table'",
            id="table",
        ),
    ],
)
def test_schema_change_gives_a_fresh_database_without_it(
    pool: Config, change: str, probe_query: str
) -> None:
    first = acquire_pooled_database(pool)
    with first.connect() as conn:
        conn.execute(change)
    release_pooled_database(first)

    second = acquire_pooled_database(pool)
    try:
        assert second.name != first.name
        assert not _database_exists(pool, first.name)
        with second.connect() as conn:
            assert conn.execute(probe_query).fetchone() == (0,)
    finally:
        release_pooled_database(second)


def test_connection_left_open_in_a_transaction_does_not_block_release(pool: Config) -> None:
    first = acquire_pooled_database(pool)
    tracked = first.connect()
    tracked.execute("INSERT INTO users (name) VALUES ('tracked')")
    untracked = connect(pool, first.name)
    try:
        untracked.execute("INSERT INTO users (name) VALUES ('untracked')")
        release_pooled_database(first)
    finally:
        untracked.close()

    second = acquire_pooled_database(pool)
    try:
        assert _count_users(second) == 0
    finally:
        release_pooled_database(second)


def test_drop_pooled_database_removes_it_and_a_second_call_does_nothing(pool: Config) -> None:
    database = acquire_pooled_database(pool)
    drop_pooled_database(pool)
    assert not _database_exists(pool, database.name)

    drop_pooled_database(pool)
    assert not _database_exists(pool, database.name)


def test_fresh_database_holds_rows_only_in_the_migrations_table(pool: Config) -> None:
    database = acquire_pooled_database(pool)
    try:
        with database.connect() as conn:
            tables = [
                str(row[0])
                for row in conn.execute(
                    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
                ).fetchall()
            ]
            counts = {
                table: int(
                    conn.execute(
                        sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table))
                    ).fetchone()[0]
                )
                for table in tables
            }
        assert counts[MIGRATIONS_TABLE] > 0
        assert {table: n for table, n in counts.items() if n and table != MIGRATIONS_TABLE} == {}
    finally:
        release_pooled_database(database)
