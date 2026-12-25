"""Migration 0038 drops planning_budget against a real Postgres: up, down, up."""

from __future__ import annotations

from kata_core.storage.provision import migrate, rollback
from support.migration_versions import versions_from
from support.scratch_db import ScratchDatabase

TABLE = "planning_budget"
VERSION = "0038_drop_planning_budget"
# This migration and every later one, oldest first.
CHAIN = versions_from(VERSION)


def _tables(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
        ).fetchall()
    return {row[0] for row in rows}


def test_migration_0038_up_drops_planning_budget(db: ScratchDatabase) -> None:
    # The db fixture has already applied every migration, 0038 included.
    assert TABLE not in _tables(db)


def test_migration_0038_down_recreates_planning_budget_then_up_drops_it_again(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        for version in reversed(CHAIN):
            assert rollback(conn) == version

    assert TABLE in _tables(db)

    with db.connect() as conn:
        assert migrate(conn) == CHAIN

    assert TABLE not in _tables(db)
