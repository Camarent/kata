"""Job document route: GET /jobs/{job_id}/document/file serves the leased job's own reader document.

A machine token (the worker) passes on `jobs.output`; an interactive token passes only for a job its
user owns. The document id comes from the leased job's payload and the owner from the job row, so a
document of another user is never returned. Unleased jobs and other users' tokens get 404.
"""

from __future__ import annotations

import json

from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.jobs.queue import enqueue
from kata_core.storage.reader_documents import insert_document
from support.oidc import FAKE_PREFIX, bearer_and_user
from support.scratch_db import ScratchDatabase

PDF = b"%PDF-1.4 body"


def _machine(cfg: Config) -> dict[str, str]:
    prefix = cfg.get("oidc", "machine_sub_prefix")
    return {"Authorization": f"Bearer {FAKE_PREFIX}{prefix}worker"}


def _document(db: ScratchDatabase, user_id: int) -> int:
    with db.connect() as conn:
        return insert_document(conn, user_id, "application/pdf", "0" * 64, PDF)


def _queue(db: ScratchDatabase, user_id: int, payload: str) -> int:
    with db.connect() as conn:
        return enqueue(conn, user_id, payload)


def _lease_next(client: TestClient, headers: dict[str, str]) -> dict[str, object]:
    resp = client.get("/jobs/next", headers=headers)
    assert resp.status_code == 200
    body: dict[str, object] = resp.json()
    return body


def test_machine_token_reads_the_leased_jobs_own_document(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    document_id = _document(db, ana_id)
    job_id = _queue(db, ana_id, json.dumps({"document_id": document_id}))
    machine = _machine(cfg)
    assert _lease_next(client, machine)["id"] == job_id

    resp = client.get(f"/jobs/{job_id}/document/file", headers=machine)

    assert resp.status_code == 200
    assert resp.content == PDF
    assert resp.headers["content-type"] == "application/pdf"


def test_document_of_another_user_is_never_returned(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    bo_id, _ = bearer_and_user(db, "bo")
    bo_document = _document(db, bo_id)
    job_id = _queue(db, ana_id, json.dumps({"document_id": bo_document}))
    machine = _machine(cfg)
    assert _lease_next(client, machine)["id"] == job_id

    resp = client.get(f"/jobs/{job_id}/document/file", headers=machine)

    assert resp.status_code == 404
    assert resp.content != PDF


def test_owner_token_on_own_leased_job_reads_the_document(
    client: TestClient, db: ScratchDatabase
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    document_id = _document(db, ana_id)
    job_id = _queue(db, ana_id, json.dumps({"document_id": document_id}))
    assert _lease_next(client, ana)["id"] == job_id

    resp = client.get(f"/jobs/{job_id}/document/file", headers=ana)

    assert resp.status_code == 200
    assert resp.content == PDF


def test_unleased_job_document_is_404(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    document_id = _document(db, ana_id)
    job_id = _queue(db, ana_id, json.dumps({"document_id": document_id}))

    resp = client.get(f"/jobs/{job_id}/document/file", headers=_machine(cfg))

    assert resp.status_code == 404


def test_other_user_token_on_leased_job_document_is_404(
    client: TestClient, db: ScratchDatabase
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _, bo = bearer_and_user(db, "bo")
    document_id = _document(db, ana_id)
    job_id = _queue(db, ana_id, json.dumps({"document_id": document_id}))
    assert _lease_next(client, ana)["id"] == job_id

    resp = client.get(f"/jobs/{job_id}/document/file", headers=bo)

    assert resp.status_code == 404


def test_job_without_document_in_payload_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    job_id = _queue(db, ana_id, "tag this")
    machine = _machine(cfg)
    assert _lease_next(client, machine)["id"] == job_id

    resp = client.get(f"/jobs/{job_id}/document/file", headers=machine)

    assert resp.status_code == 404
