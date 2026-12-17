"""Core job runner sleeps only between rounds that handled nothing or raised."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import psycopg
from kata_core.jobs.queue import enqueue
from kata_core.jobs.runner import Registry, serve
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
KIND = "course.build"


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def _ok_handler(calls: list[int]) -> Any:
    def handler(conn: psycopg.Connection[Any], job: Any) -> None:
        calls.append(job.id)

    return handler


def test_serve_runs_queued_jobs_back_to_back_without_sleeping(db: ScratchDatabase) -> None:
    calls: list[int] = []
    sleeps: list[float] = []
    registry = Registry(handlers={KIND: _ok_handler(calls)})
    with db.connect() as conn:
        user = _user(conn, "alice")
        first = enqueue(conn, user, "build 1", kind=KIND)
        second = enqueue(conn, user, "build 2", kind=KIND)
        conn.commit()

    serve(
        db.cfg,
        registry,
        clock=lambda: T0,
        sleep=sleeps.append,
        rounds=[None, None],
        database=db.name,
    )

    assert calls == [first, second]
    assert sleeps == []


def test_serve_sleeps_once_on_an_empty_queue_round(db: ScratchDatabase) -> None:
    sleeps: list[float] = []

    serve(
        db.cfg,
        Registry(handlers={KIND: _ok_handler([])}),
        clock=lambda: T0,
        sleep=sleeps.append,
        rounds=[None],
        database=db.name,
    )

    assert sleeps == [db.cfg.get("jobs", "runner_poll_seconds")]


def test_serve_sleeps_once_when_a_round_raises(db: ScratchDatabase) -> None:
    sleeps: list[float] = []

    serve(
        db.cfg,
        Registry(handlers={KIND: _ok_handler([])}),
        clock=lambda: T0,
        sleep=sleeps.append,
        rounds=[None],
        database=f"{db.name}_missing",
    )

    assert sleeps == [db.cfg.get("jobs", "runner_poll_seconds")]
