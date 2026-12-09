"""Scratch-database helper shared by the core test modules (importable as `support.scratch_db`)."""

from __future__ import annotations

from typing import Any

import uuid

import psycopg
from kata_core.config import Config
from kata_core.storage.provision import (
    MIGRATIONS_TABLE,
    connect,
    create_database,
    drop_database,
    migrate,
)
from psycopg import sql

# Names of every test database created in this run, for leak checks in test modules.
CREATED_DB_NAMES: list[str] = []


class ScratchDatabase:
    """A migrated database that tests connect to; closed and dropped at teardown."""

    def __init__(self, cfg: Config, name: str) -> None:
        self.cfg = cfg
        self.name = name
        self._conns: list[psycopg.Connection[Any]] = []

    def connect(self, *, autocommit: bool = False) -> psycopg.Connection[Any]:
        conn = connect(self.cfg, self.name, autocommit=autocommit)
        self._conns.append(conn)
        return conn

    def close(self) -> None:
        for conn in self._conns:
            conn.close()
        self._conns.clear()


def open_scratch_database(cfg: Config) -> ScratchDatabase:
    """Create, register and migrate a fresh database. Close it with close_scratch_database."""
    name = f"{cfg.get('database', 'name')}_t{uuid.uuid4().hex[:8]}"
    create_database(cfg, name)
    CREATED_DB_NAMES.append(name)
    database = ScratchDatabase(cfg, name)
    try:
        with connect(cfg, name) as conn:
            migrate(conn)
    except BaseException:
        close_scratch_database(database)
        raise
    return database


def close_scratch_database(database: ScratchDatabase) -> None:
    """Close the connections the test opened, then drop the database."""
    database.close()
    drop_database(database.cfg, database.name)


def truncate_rows(database: ScratchDatabase) -> None:
    """Empty every application table of `database` (migrations kept), so the next test starts with no rows."""
    with connect(database.cfg, database.name) as conn:
        rows = conn.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> %s",
            (MIGRATIONS_TABLE,),
        ).fetchall()
        tables = [str(row[0]) for row in rows]
        if tables:
            conn.execute(
                sql.SQL("TRUNCATE {} RESTART IDENTITY CASCADE").format(
                    sql.SQL(", ").join(sql.Identifier(table) for table in tables)
                )
            )
