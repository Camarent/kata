"""Migration rollback: the latest applied version is reverted with its down script."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.migrate import main
from kata_core.storage.provision import MIGRATIONS_TABLE, migrate, rollback
from psycopg import sql
from support.scratch_db import ScratchDatabase, close_scratch_database, open_scratch_database

PROBE_A = "9001_probe_a"
PROBE_B = "9002_probe_b"


@pytest.fixture
def scratch(cfg: Config) -> Iterator[ScratchDatabase]:
    """A database with the real migrations applied; dropped after the test."""
    database = open_scratch_database(cfg)
    yield database
    close_scratch_database(database)


def _write_migration(root: Path, version: str, up: str, down: str | None) -> None:
    (root / f"{version}.sql").write_text(up, encoding="utf-8")
    if down is not None:
        (root / "down").mkdir(exist_ok=True)
        (root / "down" / f"{version}.sql").write_text(down, encoding="utf-8")


def _tables(conn: psycopg.Connection[Any]) -> set[str]:
    rows = conn.execute(
        "SELECT table_name FROM information_schema.tables "
        "WHERE table_schema = 'public' AND table_name <> %s",
        (MIGRATIONS_TABLE,),
    ).fetchall()
    return {str(row[0]) for row in rows}


def _recorded(conn: psycopg.Connection[Any]) -> list[str]:
    rows = conn.execute(
        sql.SQL("SELECT version FROM {} ORDER BY version").format(sql.Identifier(MIGRATIONS_TABLE))
    ).fetchall()
    return [str(row[0]) for row in rows]


def test_apply_rollback_apply_gives_the_same_schema(
    scratch: ScratchDatabase, tmp_path: Path
) -> None:
    _write_migration(tmp_path, PROBE_A, "CREATE TABLE probe_a (id int);", "DROP TABLE probe_a;")
    with scratch.connect() as conn:
        before = _tables(conn)
        migrate(conn, tmp_path)
        applied = _tables(conn)

        assert rollback(conn, tmp_path) == PROBE_A
        assert _tables(conn) == before

        migrate(conn, tmp_path)
        assert _tables(conn) == applied


def test_missing_down_script_refuses_and_changes_nothing(
    scratch: ScratchDatabase, tmp_path: Path
) -> None:
    _write_migration(tmp_path, PROBE_A, "CREATE TABLE probe_a (id int);", "DROP TABLE probe_a;")
    _write_migration(tmp_path, PROBE_B, "CREATE TABLE probe_b (id int);", None)
    with scratch.connect() as conn:
        migrate(conn, tmp_path)
        tables_before = _tables(conn)
        recorded_before = _recorded(conn)

        with pytest.raises(FileNotFoundError, match=PROBE_B):
            rollback(conn, tmp_path)

        assert _tables(conn) == tables_before
        assert _recorded(conn) == recorded_before


def test_rollback_reverts_only_the_latest_version(scratch: ScratchDatabase, tmp_path: Path) -> None:
    _write_migration(tmp_path, PROBE_A, "CREATE TABLE probe_a (id int);", "DROP TABLE probe_a;")
    _write_migration(tmp_path, PROBE_B, "CREATE TABLE probe_b (id int);", "DROP TABLE probe_b;")
    with scratch.connect() as conn:
        migrate(conn, tmp_path)

        assert rollback(conn, tmp_path) == PROBE_B

        recorded = _recorded(conn)
        assert PROBE_B not in recorded
        assert PROBE_A in recorded
        assert "probe_a" in _tables(conn)
        assert "probe_b" not in _tables(conn)


def test_main_rollback_exits_1_without_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("KATA_CONFIG", raising=False)
    assert main(["--rollback"]) == 1


def test_main_rejects_check_with_rollback() -> None:
    with pytest.raises(SystemExit) as excinfo:
        main(["--check", "--rollback"])
    assert excinfo.value.code == 2
