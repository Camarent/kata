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
# The migrated template that open_scratch_database copies. Built on first use, one per process.
_template_name: str | None = None
# The config the template was built with: the session teardown drops it after the env that named it is gone.
_template_config: Config | None = None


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


def _new_database_name(cfg: Config) -> str:
    """A test database name: the configured name, '_t', and 8 random hex digits."""
    return f"{cfg.get('database', 'name')}_t{uuid.uuid4().hex[:8]}"


def _template_database(cfg: Config) -> str:
    """Name of the migrated template, created and migrated on first use in this process."""
    global _template_name, _template_config
    if _template_name is None:
        name = _new_database_name(cfg)
        CREATED_DB_NAMES.append(name)
        create_database(cfg, name)
        try:
            with connect(cfg, name) as conn:
                migrate(conn)
        except BaseException:
            drop_database(cfg, name)
            raise
        _template_name = name
        _template_config = cfg
    return _template_name


def template_config() -> Config | None:
    """The config of the last template built in this process; None when none was built."""
    return _template_config


def drop_template_database(cfg: Config) -> None:
    """Drop the template so the next open_scratch_database builds it again. No-op when none was built."""
    global _template_name, _template_config
    if _template_name is None:
        return
    drop_database(cfg, _template_name)
    _template_name = None
    _template_config = None


def open_scratch_database(cfg: Config) -> ScratchDatabase:
    """Copy the migrated template into a fresh database. Close it with close_scratch_database."""
    template = _template_database(cfg)
    name = _new_database_name(cfg)
    CREATED_DB_NAMES.append(name)
    with connect(cfg, autocommit=True) as conn:
        conn.execute(
            sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(
                sql.Identifier(name), sql.Identifier(template)
            )
        )
    return ScratchDatabase(cfg, name)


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
