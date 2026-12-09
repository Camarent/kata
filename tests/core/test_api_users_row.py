"""First authenticated API call with a new OIDC subject creates one users row; later calls reuse it."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient
from support.oidc import FAKE_PREFIX
from support.scratch_db import ScratchDatabase


def _users_with_sub(db: ScratchDatabase, sub: str) -> list[tuple[Any, ...]]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, name, created_at, oidc_sub FROM users WHERE oidc_sub = %s", (sub,)
        ).fetchall()
    return [tuple(row) for row in rows]


def test_first_call_creates_user_row(client: TestClient, db: ScratchDatabase) -> None:
    sub = "sub-first-call"
    headers = {"Authorization": f"Bearer {FAKE_PREFIX}{sub}"}

    resp = client.get("/auth/me", headers=headers)

    assert resp.status_code == 200
    rows = _users_with_sub(db, sub)
    assert len(rows) == 1
    user_id, name, created_at, oidc_sub = rows[0]
    assert user_id == resp.json()["user_id"]
    assert name
    assert created_at is not None
    assert oidc_sub == sub


def test_second_call_same_sub_adds_no_row(client: TestClient, db: ScratchDatabase) -> None:
    sub = "sub-repeat-call"
    headers = {"Authorization": f"Bearer {FAKE_PREFIX}{sub}"}

    first = client.get("/auth/me", headers=headers)
    second = client.get("/auth/me", headers=headers)

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["user_id"] == first.json()["user_id"]
    assert len(_users_with_sub(db, sub)) == 1
