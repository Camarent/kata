"""The pending cap of `request_pending` refuses a new host visibly and writes nothing.

Runs against a real Postgres.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.storage.quiz_sources import MAX_PENDING_SOURCES, request_pending
from support.scratch_db import ScratchDatabase


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


@pytest.fixture
def user_id(conn: psycopg.Connection[Any]) -> int:
    row = conn.execute(
        "INSERT INTO users (name) VALUES (%s) RETURNING id", ("cap-user",)
    ).fetchone()
    assert row is not None
    return int(row[0])


def _pending_count(conn: psycopg.Connection[Any], user_id: int) -> int:
    row = conn.execute(
        "SELECT count(*) FROM quiz_allowed_source WHERE user_id = %s AND status = 'pending'",
        (user_id,),
    ).fetchone()
    assert row is not None
    return int(row[0])


def test_request_pending_refuses_a_new_host_at_the_cap_and_keeps_the_count(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    for index in range(MAX_PENDING_SOURCES):
        assert request_pending(conn, user_id, f"host{index}.example.test") is True

    written = request_pending(conn, user_id, "one-too-many.example.test")

    assert written is False
    assert _pending_count(conn, user_id) == MAX_PENDING_SOURCES


def test_request_pending_writes_a_new_host_below_the_cap(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    written = request_pending(conn, user_id, "below-cap.example.test")

    assert written is True
    assert _pending_count(conn, user_id) == 1
