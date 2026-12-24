"""Scratch databases are copies of one migrated template: copies are migrated, isolated, rebuilt after a drop, and cleaned up."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from kata_core.config import Config
from kata_core.storage.provision import connect, pending_migrations
from support import scratch_db
from support.scratch_db import (
    CREATED_DB_NAMES,
    ScratchDatabase,
    close_scratch_database,
    drop_template_database,
    open_scratch_database,
)


@pytest.fixture
def fresh_template(cfg: Config) -> Iterator[Config]:
    """Start with no template, so each test sees the build; drop the template it built."""
    drop_template_database(cfg)
    yield cfg
    drop_template_database(cfg)


def _database_exists(cfg: Config, name: str) -> bool:
    with connect(cfg, autocommit=True) as conn:
        row = conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone()
    return row is not None


def _table_exists(database: ScratchDatabase, table: str) -> bool:
    with database.connect() as conn:
        row = conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()
    return row is not None and row[0] is not None


def test_copies_are_migrated_and_rows_stay_in_their_copy(fresh_template: Config) -> None:
    first = open_scratch_database(fresh_template)
    second = open_scratch_database(fresh_template)
    try:
        with first.connect() as conn:
            conn.execute("CREATE TABLE probe_rows (id integer)")
            conn.execute("INSERT INTO probe_rows VALUES (1)")
        with first.connect() as conn:
            assert pending_migrations(conn) == []
            assert conn.execute("SELECT count(*) FROM probe_rows").fetchone() == (1,)
        with second.connect() as conn:
            assert pending_migrations(conn) == []
        assert not _table_exists(second, "probe_rows")
    finally:
        close_scratch_database(second)
        close_scratch_database(first)


def test_migrate_runs_once_for_two_opens(
    fresh_template: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[Any] = []
    real_migrate = scratch_db.migrate

    def counting_migrate(conn: Any, *args: Any, **kwargs: Any) -> Any:
        calls.append(conn)
        return real_migrate(conn, *args, **kwargs)

    monkeypatch.setattr(scratch_db, "migrate", counting_migrate)
    first = open_scratch_database(fresh_template)
    second = open_scratch_database(fresh_template)
    close_scratch_database(second)
    close_scratch_database(first)
    assert len(calls) == 1


def test_failed_template_build_leaves_no_database_and_next_open_rebuilds(
    fresh_template: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    def failing_migrate(conn: Any, *args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("migration failed on purpose")

    monkeypatch.setattr(scratch_db, "migrate", failing_migrate)
    with pytest.raises(RuntimeError, match="migration failed on purpose"):
        open_scratch_database(fresh_template)
    failed_template = CREATED_DB_NAMES[-1]
    assert not _database_exists(fresh_template, failed_template)

    monkeypatch.undo()
    database = open_scratch_database(fresh_template)
    try:
        with database.connect() as conn:
            assert pending_migrations(conn) == []
    finally:
        close_scratch_database(database)


def test_drop_template_removes_it_is_idempotent_and_next_open_rebuilds(
    fresh_template: Config,
) -> None:
    database = open_scratch_database(fresh_template)
    template = CREATED_DB_NAMES[-2]
    close_scratch_database(database)
    assert _database_exists(fresh_template, template)

    drop_template_database(fresh_template)
    assert not _database_exists(fresh_template, template)
    drop_template_database(fresh_template)

    rebuilt = open_scratch_database(fresh_template)
    try:
        rebuilt_template = CREATED_DB_NAMES[-2]
        assert rebuilt_template != template
        assert _database_exists(fresh_template, rebuilt_template)
    finally:
        close_scratch_database(rebuilt)


def test_template_name_is_registered_for_the_leak_check(fresh_template: Config) -> None:
    database = open_scratch_database(fresh_template)
    try:
        template = scratch_db._template_name
        assert template is not None
        assert template in CREATED_DB_NAMES
        assert template.startswith(f"{fresh_template.get('database', 'name')}_t")
        assert template != database.name
    finally:
        close_scratch_database(database)
