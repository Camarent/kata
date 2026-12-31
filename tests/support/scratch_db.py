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


def pooled_database_name() -> str | None:
    """The name of the pooled database; None when none is pooled.

    The pool lives until the session fixture drops it, so a module-level leak check must not count it.
    """
    return None if _pool_database is None else _pool_database.name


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


def migrations_dir_through(version: str) -> tempfile.TemporaryDirectory[str]:
    """A temp migrations folder holding the real migrations up to and including `version`, with their downs.

    The caller removes it with cleanup(). Raises ValueError when `version` is not a real migration.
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
    except BaseException:
        scratch.cleanup()
        raise
    return scratch


def open_scratch_database_at(cfg: Config, version: str) -> ScratchDatabase:
    """A fresh database migrated only up to and including `version`; no later migration is applied.

    The migrations up to `version` and their down scripts are copied into a temp directory,
    which is `migrations_dir` of the result and is removed by close_scratch_database.
    Raises ValueError when `version` is not a migration in the real migrations folder.
    """
    scratch = migrations_dir_through(version)
    try:
        root = Path(scratch.name)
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


def _application_tables(conn: psycopg.Connection[Any]) -> list[str]:
    """Every public table except the migrations table."""
    rows = conn.execute(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> %s",
        (MIGRATIONS_TABLE,),
    ).fetchall()
    return [str(row[0]) for row in rows]


def truncate_rows(database: ScratchDatabase) -> None:
    """Empty every application table of `database` (migrations kept), so the next test starts with no rows."""
    with connect(database.cfg, database.name) as conn:
        tables = _application_tables(conn)
        if tables:
            conn.execute(
                sql.SQL("TRUNCATE {} RESTART IDENTITY CASCADE").format(
                    sql.SQL(", ").join(sql.Identifier(table) for table in tables)
                )
            )


# The one pooled database of this process, and the schema fingerprint taken when it was made.
_pool_database: ScratchDatabase | None = None
_pool_fingerprint: str | None = None

# Schema objects of the public schema, one text line each, sorted. Function bodies are hashed.
_SCHEMA_FINGERPRINT_SQL = """
SELECT coalesce(string_agg(item, chr(10) ORDER BY item), '')
FROM (
    SELECT 'relation ' || c.relname || ' ' || c.relkind::text AS item
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
    UNION ALL
    SELECT 'column ' || table_name || '.' || column_name || ' ' || data_type || ' '
        || is_nullable || ' ' || coalesce(column_default, '')
    FROM information_schema.columns WHERE table_schema = 'public'
    UNION ALL
    SELECT 'function ' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') '
        || md5(p.prosrc)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
    UNION ALL
    SELECT 'constraint ' || c.conname || ' ' || pg_get_constraintdef(c.oid)
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = 'public'
    UNION ALL
    SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
    UNION ALL
    SELECT 'trigger ' || t.tgname || ' ' || t.tgrelid::regclass::text
    FROM pg_trigger t WHERE NOT t.tgisinternal
    UNION ALL
    SELECT 'extension ' || extname || ' ' || extversion FROM pg_extension
    UNION ALL
    SELECT 'setting ' || s.setrole::text || ' ' || coalesce(array_to_string(s.setconfig, ','), '')
    FROM pg_db_role_setting s
    WHERE s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())
) items
"""


def _database_exists(cfg: Config, name: str) -> bool:
    with connect(cfg, autocommit=True) as conn:
        row = conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone()
    return row is not None


def _schema_fingerprint(conn: psycopg.Connection[Any]) -> str:
    """Schema objects, database settings and migrations-table rows, as one comparable text."""
    schema = str(conn.execute(_SCHEMA_FINGERPRINT_SQL).fetchone()[0])
    versions: list[str] = []
    if conn.execute("SELECT to_regclass(%s)", (MIGRATIONS_TABLE,)).fetchone()[0] is not None:
        rows = conn.execute(
            sql.SQL("SELECT version FROM {} ORDER BY version").format(
                sql.Identifier(MIGRATIONS_TABLE)
            )
        ).fetchall()
        versions = [str(row[0]) for row in rows]
    return "\n".join([schema, *versions])


def _terminate_other_backends(cfg: Config, name: str) -> None:
    """End every session still connected to database `name`, so it can be emptied or dropped."""
    with connect(cfg, autocommit=True) as conn:
        conn.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity"
            " WHERE datname = %s AND pid <> pg_backend_pid()",
            (name,),
        )


def _reset_rows(conn: psycopg.Connection[Any]) -> None:
    """Empty the tables that hold rows and restart every sequence that has been used."""
    tables = [
        table
        for table in _application_tables(conn)
        if conn.execute(
            sql.SQL("SELECT EXISTS (SELECT 1 FROM {})").format(sql.Identifier(table))
        ).fetchone()[0]
    ]
    if tables:
        conn.execute(
            sql.SQL("TRUNCATE {} RESTART IDENTITY CASCADE").format(
                sql.SQL(", ").join(sql.Identifier(table) for table in tables)
            )
        )
    used = conn.execute(
        "SELECT schemaname, sequencename FROM pg_sequences"
        " WHERE schemaname = 'public' AND last_value IS NOT NULL"
    ).fetchall()
    for schema, sequence in used:
        conn.execute(
            sql.SQL("ALTER SEQUENCE {}.{} RESTART").format(
                sql.Identifier(str(schema)), sql.Identifier(str(sequence))
            )
        )


def _forget_pool() -> None:
    global _pool_database, _pool_fingerprint
    _pool_database = None
    _pool_fingerprint = None


def acquire_pooled_database(cfg: Config) -> ScratchDatabase:
    """The pooled scratch database of this process; made by open_scratch_database on first use.

    Hand it back with release_pooled_database. Each acquisition returns the same database
    name, emptied by the release before it.
    """
    global _pool_database, _pool_fingerprint
    if _pool_database is None:
        database = open_scratch_database(cfg)
        with connect(cfg, database.name) as conn:
            _pool_fingerprint = _schema_fingerprint(conn)
        _pool_database = database
    return _pool_database


def release_pooled_database(database: ScratchDatabase) -> None:
    """Close the test's connections and empty the pooled database for the next acquisition.

    A schema change, a dropped database or a changed migrations table makes the pool drop the
    database and forget it, so the next acquisition builds a new one. Raises ValueError when
    `database` is not the pooled database.
    """
    if database is not _pool_database:
        raise ValueError(f"database {database.name} is not the pooled database")
    database.close()
    cfg = database.cfg
    if not _database_exists(cfg, database.name):
        _forget_pool()
        return
    _terminate_other_backends(cfg, database.name)
    with connect(cfg, database.name) as conn:
        fingerprint = _schema_fingerprint(conn)
        if fingerprint == _pool_fingerprint:
            _reset_rows(conn)
    if fingerprint != _pool_fingerprint:
        drop_database(cfg, database.name)
        _forget_pool()


def drop_pooled_database(cfg: Config) -> None:
    """Drop the pooled database and forget it. No-op when none is pooled."""
    if _pool_database is None:
        return
    database = _pool_database
    database.close()
    _terminate_other_backends(cfg, database.name)
    drop_database(cfg, database.name)
    _forget_pool()
