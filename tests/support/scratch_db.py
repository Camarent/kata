"""Scratch-database helper shared by the core test modules (importable as `support.scratch_db`)."""

from __future__ import annotations

import shutil
import tempfile
import uuid
from pathlib import Path
from typing import Any

import psycopg
from kata_core.config import Config
from kata_core.storage.provision import (
    MIGRATION_GLOB,
    MIGRATIONS_DIR,
    MIGRATIONS_DOWN_DIR,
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
    """A migrated database that tests connect to; closed and dropped at teardown.

    `migrations_dir` is the folder its migrate and rollback calls must use: the real one,
    or for open_scratch_database_at a temp copy holding only the versions up to that one.
    """

    def __init__(
        self,
        cfg: Config,
        name: str,
        migrations_dir: Path = MIGRATIONS_DIR,
        scratch: tempfile.TemporaryDirectory[str] | None = None,
    ) -> None:
        self.cfg = cfg
        self.name = name
        self.migrations_dir = migrations_dir
        self._scratch = scratch
        self._conns: list[psycopg.Connection[Any]] = []

    def connect(self, *, autocommit: bool = False) -> psycopg.Connection[Any]:
        conn = connect(self.cfg, self.name, autocommit=autocommit)
        self._conns.append(conn)
        return conn

    def close(self) -> None:
        for conn in self._conns:
            conn.close()
        self._conns.clear()
        if self._scratch is not None:
            self._scratch.cleanup()
            self._scratch = None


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


def template_name() -> str | None:
    """The name of the migrated template built in this process; None when none was built.

    The template lives for the whole process and is dropped by the session fixture, so a
    module-level leak check must not count it.
    """
    return _template_name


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


def open_scratch_database_at(cfg: Config, version: str) -> ScratchDatabase:
    """A fresh database migrated only up to and including `version`; no later migration is applied.

    The migrations up to `version` and their down scripts are copied into a temp directory,
    which is `migrations_dir` of the result and is removed by close_scratch_database.
    Raises ValueError when `version` is not a migration in the real migrations folder.
    """
    names = [path.stem for path in sorted(MIGRATIONS_DIR.glob(MIGRATION_GLOB))]
    if version not in names:
        raise ValueError(f"migration {version} not found in {MIGRATIONS_DIR}")
    scratch = tempfile.TemporaryDirectory(prefix="kata-migrations-")
    try:
        root = Path(scratch.name)
        (root / MIGRATIONS_DOWN_DIR).mkdir()
        for name in names[: names.index(version) + 1]:
            shutil.copy2(MIGRATIONS_DIR / f"{name}.sql", root / f"{name}.sql")
            down = MIGRATIONS_DIR / MIGRATIONS_DOWN_DIR / f"{name}.sql"
            if down.is_file():
                shutil.copy2(down, root / MIGRATIONS_DOWN_DIR / f"{name}.sql")
        database_name = _new_database_name(cfg)
        CREATED_DB_NAMES.append(database_name)
        create_database(cfg, database_name)
        try:
            with connect(cfg, database_name) as conn:
                migrate(conn, root)
        except BaseException:
            drop_database(cfg, database_name)
            raise
    except BaseException:
        scratch.cleanup()
        raise
    return ScratchDatabase(cfg, database_name, migrations_dir=root, scratch=scratch)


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
