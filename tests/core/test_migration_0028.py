"""Migration 0028 drops the device-auth and course-artifact tables against a real Postgres."""

from __future__ import annotations

from kata_core.storage.provision import migrate
from support.scratch_db import ScratchDatabase

DROPPED = ("enrolment_codes", "devices", "course_artifact")
KEPT = ("event", "users", "course", "course_file")


def _tables(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
        ).fetchall()
    return {row[0] for row in rows}


def test_migration_0028_drops_three_tables_and_keeps_the_rest(db: ScratchDatabase) -> None:
    # The db fixture has already applied every migration, 0028 included.
    tables = _tables(db)
    for name in DROPPED:
        assert name not in tables, name
    for name in KEPT:
        assert name in tables, name


def test_migration_0028_reapply_is_a_no_op(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert migrate(conn) == []
    tables = _tables(db)
    for name in DROPPED:
        assert name not in tables, name
    for name in KEPT:
        assert name in tables, name
