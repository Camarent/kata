"""Job usage route: POST /jobs/{job_id}/usage records spend against the job's owner, for a leased job.

A machine token (the worker) passes on `jobs.output`; an interactive token passes only for its own
job. Unleased jobs, other users' tokens and stale leases get 404.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.jobs.queue import enqueue
from kata_core.storage.usage import get_usage
from support.oidc import FAKE_PREFIX, bearer_and_user
from support.scratch_db import ScratchDatabase


def _machine(cfg: Config) -> dict[str, str]:
    prefix = cfg.get("oidc", "machine_sub_prefix")
    return {"Authorization": f"Bearer {FAKE_PREFIX}{prefix}worker"}


def _queue(db: ScratchDatabase, user_id: int, payload: str) -> int:
    with db.connect() as conn:
        return enqueue(conn, user_id, payload)


def _usage(db: ScratchDatabase, user_id: int) -> tuple[int, int]:
    # Read the day at call time, right after the request under test (the API uses the real clock).
    with db.connect() as conn:
        return get_usage(conn, user_id, datetime.now(UTC).date())


def _lease_next(client: TestClient, headers: dict[str, str]) -> dict[str, object]:
    resp = client.get("/jobs/next", headers=headers)
    assert resp.status_code == 200
    body: dict[str, object] = resp.json()
    return body


def test_machine_usage_on_leased_job_lands_on_the_owner_only(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    bo_id, _ = bearer_and_user(db, "bo")
    job_id = _queue(db, ana_id, "tag this")
    machine = _machine(cfg)
    assert _lease_next(client, machine)["id"] == job_id

    resp = client.post(f"/jobs/{job_id}/usage", json={"micro_usd": 700}, headers=machine)

    assert resp.status_code == 204
    assert _usage(db, ana_id) == (700, 1)
    assert _usage(db, bo_id) == (0, 0)


def test_owner_token_on_own_leased_job_is_accepted(client: TestClient, db: ScratchDatabase) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(db, ana_id, "tag this")
    assert _lease_next(client, ana)["id"] == job_id

    resp = client.post(f"/jobs/{job_id}/usage", json={"micro_usd": 300}, headers=ana)

    assert resp.status_code == 204
    assert _usage(db, ana_id) == (300, 1)


def test_other_user_token_on_leased_job_is_404(client: TestClient, db: ScratchDatabase) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _, bo = bearer_and_user(db, "bo")
    job_id = _queue(db, ana_id, "tag this")
    assert _lease_next(client, ana)["id"] == job_id

    resp = client.post(f"/jobs/{job_id}/usage", json={"micro_usd": 300}, headers=bo)

    assert resp.status_code == 404
    assert _usage(db, ana_id) == (0, 0)


def test_owner_reads_usage_of_own_leased_job(client: TestClient, db: ScratchDatabase) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(db, ana_id, "tag this")
    assert _lease_next(client, ana)["id"] == job_id
    assert (
        client.post(f"/jobs/{job_id}/usage", json={"micro_usd": 300}, headers=ana).status_code
        == 204
    )

    resp = client.get(f"/jobs/{job_id}/usage", headers=ana)

    assert resp.status_code == 200
    assert resp.json()["micro_usd"] == 300
    assert resp.json()["calls"] == 1


def test_other_user_reads_usage_of_leased_job_is_404(
    client: TestClient, db: ScratchDatabase
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _, bo = bearer_and_user(db, "bo")
    job_id = _queue(db, ana_id, "tag this")
    assert _lease_next(client, ana)["id"] == job_id

    resp = client.get(f"/jobs/{job_id}/usage", headers=bo)

    assert resp.status_code == 404


def test_unleased_job_is_404(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    job_id = _queue(db, ana_id, "tag this")

    resp = client.post(f"/jobs/{job_id}/usage", json={"micro_usd": 300}, headers=_machine(cfg))

    assert resp.status_code == 404
    assert _usage(db, ana_id) == (0, 0)


def test_stale_lease_pin_is_404(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    job_id = _queue(db, ana_id, "tag this")
    machine = _machine(cfg)
    lease = _lease_next(client, machine)["lease_expires_at"]
    assert lease is not None

    stale = client.post(
        f"/jobs/{job_id}/usage",
        json={"micro_usd": 300},
        headers=machine,
        params={"lease_expires_at": "2001-01-01T00:00:00+00:00"},
    )
    fresh = client.post(
        f"/jobs/{job_id}/usage",
        json={"micro_usd": 300},
        headers=machine,
        params={"lease_expires_at": lease},
    )

    assert stale.status_code == 404
    assert fresh.status_code == 204
    assert _usage(db, ana_id) == (300, 1)


def test_negative_micro_usd_is_422(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    job_id = _queue(db, ana_id, "tag this")
    machine = _machine(cfg)
    assert _lease_next(client, machine)["id"] == job_id

    resp = client.post(f"/jobs/{job_id}/usage", json={"micro_usd": -1}, headers=machine)

    assert resp.status_code == 422
    assert _usage(db, ana_id) == (0, 0)
