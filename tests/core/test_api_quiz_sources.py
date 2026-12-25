"""API allowed-source routes: list, trust and revoke by row id, and an unknown host becomes pending.

Runs against a real migrated Postgres; each test gets its own scratch database.
"""

from __future__ import annotations

import json

from fastapi.testclient import TestClient
from kata_core.api.routes.quiz import MAX_PAGE_TEXT_CHARS
from kata_core.config import Config
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

DEFAULT_HOST_URL = "https://docs.python.org/3/library/json.html"
UNKNOWN_URL = "https://unknown.test/page"


def _fetch_jobs(db: ScratchDatabase) -> list[tuple[str, str]]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT kind, payload FROM jobs WHERE kind = 'quiz.fetch' ORDER BY id"
        ).fetchall()
    return [(str(r[0]), str(r[1])) for r in rows]


def _row_status(db: ScratchDatabase, row_id: int) -> str | None:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT status FROM quiz_allowed_source WHERE id = %s", (row_id,)
        ).fetchone()
    return None if row is None else str(row[0])


def _listed_id(client: TestClient, headers: dict[str, str], host: str) -> int:
    resp = client.get("/quiz/sources", headers=headers)
    assert resp.status_code == 200
    ids = [row["id"] for row in resp.json() if row["host"] == host]
    assert len(ids) == 1
    row_id: int = ids[0]
    return row_id


def test_list_shows_seeded_default_hosts_as_trusted(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = bearer_for(db, "ana")
    resp = client.get("/quiz/sources", headers=headers)
    assert resp.status_code == 200
    statuses = {row["host"]: row["status"] for row in resp.json()}
    assert statuses["docs.python.org"] == "trusted"


def test_unknown_host_becomes_pending_and_400_without_fetch(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = bearer_for(db, "ana")
    resp = client.post("/quiz/sources", json={"url": UNKNOWN_URL}, headers=headers)
    assert resp.status_code == 400
    assert resp.json()["detail"] == {
        "code": "source_pending",
        "message": "source is pending: the owner must trust it before a quiz uses it",
    }
    assert _fetch_jobs(db) == []
    rows = client.get("/quiz/sources", headers=headers).json()
    assert [(r["host"], r["status"]) for r in rows if r["host"] == "unknown.test"] == [
        ("unknown.test", "pending")
    ]


def test_trusted_pending_host_is_fetched_after_trust(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = bearer_for(db, "ana")
    client.post("/quiz/sources", json={"url": UNKNOWN_URL}, headers=headers)
    row_id = _listed_id(client, headers, "unknown.test")
    resp = client.post(f"/quiz/sources/{row_id}/trust", headers=headers)
    assert resp.status_code == 204
    assert _row_status(db, row_id) == "trusted"
    resp = client.post("/quiz/sources", json={"url": UNKNOWN_URL}, headers=headers)
    assert resp.status_code == 202
    assert _fetch_jobs(db) == [("quiz.fetch", json.dumps({"url": UNKNOWN_URL}))]


def test_revoke_marks_row_removed_and_drops_it_from_list(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = bearer_for(db, "ana")
    row_id = _listed_id(client, headers, "docs.python.org")
    resp = client.post(f"/quiz/sources/{row_id}/revoke", headers=headers)
    assert resp.status_code == 204
    assert _row_status(db, row_id) == "removed"
    hosts = [row["host"] for row in client.get("/quiz/sources", headers=headers).json()]
    assert "docs.python.org" not in hosts


def test_trust_and_revoke_of_another_users_row_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = bearer_for(db, "ana")
    bo = bearer_for(db, "bo")
    row_id = _listed_id(client, ana, "docs.python.org")
    assert client.post(f"/quiz/sources/{row_id}/revoke", headers=bo).status_code == 404
    assert client.post(f"/quiz/sources/{row_id}/trust", headers=bo).status_code == 404
    assert _row_status(db, row_id) == "trusted"


def test_over_long_page_text_is_rejected_and_enqueues_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = bearer_for(db, "ana")
    too_long = "x" * (MAX_PAGE_TEXT_CHARS + 1)
    resp = client.post(
        "/quiz/sources", json={"url": DEFAULT_HOST_URL, "page_text": too_long}, headers=headers
    )
    assert resp.status_code == 422
    assert _fetch_jobs(db) == []


def test_page_text_is_carried_in_the_fetch_payload(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = bearer_for(db, "ana")
    resp = client.post(
        "/quiz/sources",
        json={"url": DEFAULT_HOST_URL, "page_text": "json.loads parses a string."},
        headers=headers,
    )
    assert resp.status_code == 202
    expected = {"url": DEFAULT_HOST_URL, "page_text": "json.loads parses a string."}
    assert _fetch_jobs(db) == [("quiz.fetch", json.dumps(expected))]
