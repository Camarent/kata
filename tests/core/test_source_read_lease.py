"""Source read jobs keep a lease that covers all their pieces; other kinds keep the general lease."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.routes import jobs as jobs_routes
from kata_core.config import EXAMPLE_PATH, load_config
from kata_core.jobs.queue import DEFAULT_KIND, claim_next, enqueue
from kata_core.planning.job_kinds import SOURCE_READ_KIND
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
GENERAL_LEASE_SECONDS = 900
SOURCE_READ_LEASE_SECONDS = 7200
SOURCE_READ_LEASES = {SOURCE_READ_KIND: SOURCE_READ_LEASE_SECONDS}


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def _claim(conn: psycopg.Connection[Any], user_id: int, kind: str, now: datetime) -> Any:
    return claim_next(
        conn,
        user_id,
        now,
        GENERAL_LEASE_SECONDS,
        (kind,),
        None,
        lease_seconds_by_kind=SOURCE_READ_LEASES,
    )


def test_source_read_job_is_not_reclaimed_before_its_own_lease_ends(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "ana")
        enqueue(conn, user, "body", kind=SOURCE_READ_KIND)
        first = _claim(conn, user, SOURCE_READ_KIND, T0)
        assert first is not None
        # Past the general lease, but inside the source read lease: still leased to the first worker.
        later = T0 + timedelta(seconds=GENERAL_LEASE_SECONDS + 1)
        assert _claim(conn, user, SOURCE_READ_KIND, later) is None


def test_source_read_job_is_reclaimable_after_its_lease(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "ben")
        job_id = enqueue(conn, user, "body", kind=SOURCE_READ_KIND)
        first = _claim(conn, user, SOURCE_READ_KIND, T0)
        assert first is not None
        after = T0 + timedelta(seconds=SOURCE_READ_LEASE_SECONDS + 1)
        again = _claim(conn, user, SOURCE_READ_KIND, after)
        assert again is not None
        assert again.id == job_id
        assert again.lease_expires_at == after + timedelta(seconds=SOURCE_READ_LEASE_SECONDS)


def test_other_kind_keeps_the_general_lease(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "cy")
        job_id = enqueue(conn, user, "tag this", kind=DEFAULT_KIND)
        first = _claim(conn, user, DEFAULT_KIND, T0)
        assert first is not None
        after = T0 + timedelta(seconds=GENERAL_LEASE_SECONDS + 1)
        again = _claim(conn, user, DEFAULT_KIND, after)
        assert again is not None
        assert again.id == job_id


@pytest.fixture
def spied_claims(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[dict[str, Any]]]:
    """Record the arguments the next-job route passes to claim_next; the real claim still runs."""
    calls: list[dict[str, Any]] = []
    real_claim_next = jobs_routes.claim_next

    def spy(*args: Any, **kwargs: Any) -> Any:
        calls.append(kwargs)
        return real_claim_next(*args, **kwargs)

    monkeypatch.setattr(jobs_routes, "claim_next", spy)
    yield calls


def test_next_job_route_passes_source_read_lease(
    client: TestClient, db: ScratchDatabase, spied_claims: list[dict[str, Any]]
) -> None:
    headers = bearer_for(db, "dee")
    user_id = client.get("/auth/me", headers=headers).json()["user_id"]
    with db.connect() as conn:
        enqueue(conn, user_id, "body", kind=SOURCE_READ_KIND)
        conn.commit()

    resp = client.get(f"/jobs/next?kind={SOURCE_READ_KIND}", headers=headers)

    assert resp.status_code == 200
    assert spied_claims == [{"lease_seconds_by_kind": SOURCE_READ_LEASES}]


def test_jobs_section_without_the_lease_key_resolves_to_the_example_value(tmp_path: Path) -> None:
    lines = EXAMPLE_PATH.read_text(encoding="utf-8").splitlines(keepends=True)
    host_file = tmp_path / "kata.toml"
    host_file.write_text(
        "".join(line for line in lines if not line.startswith("source_read_lease_seconds")),
        encoding="utf-8",
    )

    cfg = load_config(host_file, env={})

    assert int(cfg.get("jobs", "source_read_lease_seconds")) == SOURCE_READ_LEASE_SECONDS
