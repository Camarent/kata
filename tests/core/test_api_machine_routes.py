"""Machine (client credentials) routes: the worker pulls and reports across users, a device batch
ingests for the user named by `user_sub`. Every other route refuses a machine token with 403.
Interactive tokens stay scoped to their own user."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.jobs.queue import enqueue
from support.oidc import FAKE_PREFIX, bearer_and_user
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens and event times against the real clock


def _machine(cfg: Config) -> dict[str, str]:
    prefix = cfg.get("oidc", "machine_sub_prefix")
    return {"Authorization": f"Bearer {FAKE_PREFIX}{prefix}worker"}


def _queue(db: ScratchDatabase, user_id: int, payload: str) -> int:
    with db.connect() as conn:
        return enqueue(conn, user_id, payload)


def _job_row(db: ScratchDatabase, job_id: int) -> tuple[Any, ...]:
    with db.connect() as conn:
        row = conn.execute("SELECT status, user_id, output FROM jobs WHERE id = %s", (job_id,))
        found = row.fetchone()
    assert found is not None
    return tuple(found)


def _event_rows(db: ScratchDatabase, event_id: str) -> list[tuple[Any, ...]]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT user_id, device_id FROM event WHERE event_id = %s", (event_id,)
        ).fetchall()
    return [tuple(row) for row in rows]


def _event(event_id: str) -> dict[str, Any]:
    return {
        "event_id": event_id,
        "type": "terminal.command",
        "occurred_at": NOW.isoformat(),
        "payload": {},
    }


def test_machine_claims_across_users_then_reports_for_the_owner(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    bo_id, _ = bearer_and_user(db, "bo")
    ana_job = _queue(db, ana_id, "ana's job")
    bo_job = _queue(db, bo_id, "bo's job")
    machine = _machine(cfg)

    first = client.get("/jobs/next", headers=machine)
    assert first.status_code == 200
    assert first.json()["id"] == ana_job
    second = client.get("/jobs/next", headers=machine)
    assert second.json()["id"] == bo_job
    assert client.get("/jobs/next", headers=machine).status_code == 204

    body = {"category": "lang", "topic": "loops"}
    assert client.post(f"/jobs/{ana_job}/result", json=body, headers=machine).status_code == 204
    assert _job_row(db, ana_job)[0] == "done"
    assert client.post(f"/jobs/{bo_job}/fail", headers=machine).status_code == 204
    assert _job_row(db, bo_job)[0] == "failed"


def test_machine_output_on_leased_job_reaches_the_hook_path(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    job_id = _queue(db, ana_id, "ana's job")
    machine = _machine(cfg)
    client.get("/jobs/next", headers=machine)

    # The default kind has no output hook: 422 means the job was found and leased for the machine,
    # and the core fails it with parse_error.
    resp = client.post(f"/jobs/{job_id}/output", json={"output": {"x": 1}}, headers=machine)
    assert resp.status_code == 422
    assert _job_row(db, job_id)[0] == "failed"


def test_interactive_worker_is_scoped_to_its_own_user(
    client: TestClient, db: ScratchDatabase
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _, bob = bearer_and_user(db, "bob")
    ana_job = _queue(db, ana_id, "ana's job")
    assert client.get("/jobs/next", headers=bob).status_code == 204
    claimed = client.get("/jobs/next", headers=ana)
    assert claimed.json()["id"] == ana_job
    result = {"category": "c", "topic": "t"}
    assert client.post(f"/jobs/{ana_job}/result", json=result, headers=bob).status_code == 404
    assert client.post(f"/jobs/{ana_job}/fail", headers=bob).status_code == 404
    assert _job_row(db, ana_job)[0] == "leased"


def test_machine_is_refused_on_other_routes(client: TestClient, cfg: Config) -> None:
    machine = _machine(cfg)
    assert client.post("/jobs", json={"payload": "x"}, headers=machine).status_code == 403
    assert client.get("/v1/messages", headers=machine).status_code == 403
    assert client.get("/concepts/marks", headers=machine).status_code == 403


def test_machine_ingest_writes_for_the_named_user_with_no_device(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    body = {"events": [_event("m1")], "user_sub": f"sub-{ana_id}"}
    resp = client.post("/v1/events", json=body, headers=_machine(cfg))
    assert resp.status_code == 200
    assert resp.json()["results"][0]["status"] == "accepted"
    assert _event_rows(db, "m1") == [(ana_id, None)]


def test_machine_ingest_unknown_sub_is_404_and_writes_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    body = {"events": [_event("m2")], "user_sub": "sub-nobody"}
    resp = client.post("/v1/events", json=body, headers=_machine(cfg))
    assert resp.status_code == 404
    assert _event_rows(db, "m2") == []


def test_machine_ingest_without_user_sub_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    resp = client.post("/v1/events", json={"events": [_event("m3")]}, headers=_machine(cfg))
    assert resp.status_code == 422
    assert _event_rows(db, "m3") == []


def test_interactive_ingest_refuses_user_sub(client: TestClient, db: ScratchDatabase) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    _, bob = bearer_and_user(db, "bob")
    body = {"events": [_event("i1")], "user_sub": f"sub-{ana_id}"}
    assert client.post("/v1/events", json=body, headers=bob).status_code == 422
    assert _event_rows(db, "i1") == []


def test_interactive_ingest_stays_on_own_user(client: TestClient, db: ScratchDatabase) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    resp = client.post("/v1/events", json={"events": [_event("i2")]}, headers=ana)
    assert resp.status_code == 200
    assert _event_rows(db, "i2") == [(ana_id, None)]
