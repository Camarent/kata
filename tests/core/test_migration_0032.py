"""Migration 0032 adds the quiz_allowed_source table against a real Postgres."""

from __future__ import annotations

import psycopg
import pytest
from kata_core.storage.provision import migrate
from support.scratch_db import ScratchDatabase

TABLE = "quiz_allowed_source"


def _tables(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
        ).fetchall()
    return {row[0] for row in rows}


def _insert_user(conn: psycopg.Connection[object]) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES ('quiz-user') RETURNING id").fetchone()
    assert row is not None
    return int(row[0])


def test_migration_0032_creates_quiz_allowed_source(db: ScratchDatabase) -> None:
    # The db fixture has already applied every migration, 0032 included.
    assert TABLE in _tables(db)


def test_migration_0032_reapply_is_a_no_op(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert migrate(conn) == []
    assert TABLE in _tables(db)


@pytest.mark.parametrize(
    ("tier", "status"),
    [
        pytest.param(1, "trusted", id="tier1-trusted"),
        pytest.param(2, "pending", id="tier2-pending"),
        pytest.param(2, "removed", id="tier2-removed"),
    ],
)
def test_migration_0032_accepts_valid_tier_and_status(
    db: ScratchDatabase, tier: int, status: str
) -> None:
    with db.connect() as conn:
        user_id = _insert_user(conn)
        conn.execute(
            f"INSERT INTO {TABLE} (user_id, host, tier, status) VALUES (%s, %s, %s, %s)",
            (user_id, "example.org", tier, status),
        )


@pytest.mark.parametrize(
    ("tier", "status"),
    [
        pytest.param(3, "trusted", id="bad-tier"),
        pytest.param(1, "banned", id="bad-status"),
    ],
)
def test_migration_0032_rejects_invalid_tier_or_status(
    db: ScratchDatabase, tier: int, status: str
) -> None:
    with db.connect() as conn:
        user_id = _insert_user(conn)
        with pytest.raises(psycopg.errors.CheckViolation):
            conn.execute(
                f"INSERT INTO {TABLE} (user_id, host, tier, status) VALUES (%s, %s, %s, %s)",
                (user_id, "example.org", tier, status),
            )


def test_migration_0032_unique_user_and_host(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _insert_user(conn)
        conn.execute(
            f"INSERT INTO {TABLE} (user_id, host, tier, status) VALUES (%s, %s, 1, 'trusted')",
            (user_id, "example.org"),
        )
        with pytest.raises(psycopg.errors.UniqueViolation):
            conn.execute(
                f"INSERT INTO {TABLE} (user_id, host, tier, status) VALUES (%s, %s, 2, 'pending')",
                (user_id, "example.org"),
            )
