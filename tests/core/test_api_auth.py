"""API auth: legacy enrol, current user (OIDC bearer), device revoke, against a real migrated Postgres."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi.testclient import TestClient
from kata_core.auth.service import authenticate, new_enrolment
from kata_core.config import Config
from kata_core.storage.devices import list_devices
from kata_core.storage.users import create_user
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock


def _user_code(db: ScratchDatabase, cfg: Config, name: str) -> tuple[int, str]:
    """Create user `name` and issue an enrolment code for them. Return (user_id, raw code)."""
    with db.connect() as conn:
        uid = create_user(conn, name)
        code = new_enrolment(conn, uid, cfg, NOW)
    return uid, code


def _enrol(client: TestClient, code: str, label: str) -> str:
    resp = client.post("/auth/enrol", json={"code": code, "label": label})
    assert resp.status_code == 200
    token: str = resp.json()["token"]
    return token


def test_enrol_returns_a_device_token(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    uid, code = _user_code(db, cfg, "ana")
    resp = client.post("/auth/enrol", json={"code": code, "label": "phone"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["expires_in"] == cfg.get("auth", "token_ttl_seconds")
    with db.connect() as conn:
        ctx = authenticate(conn, body["token"])
    assert ctx is not None
    assert ctx.user_id == uid


def test_me_returns_the_oidc_user(client: TestClient, db: ScratchDatabase) -> None:
    uid, headers = bearer_and_user(db, "ana")
    me = client.get("/auth/me", headers=headers)
    assert me.status_code == 200
    assert me.json() == {"user_id": uid, "name": "ana"}


def test_me_without_header_is_401(client: TestClient) -> None:
    resp = client.get("/auth/me")
    assert resp.status_code == 401
    assert "detail" in resp.json()


def test_device_token_is_not_a_bearer_for_the_api(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    _uid, code = _user_code(db, cfg, "ana")
    token = _enrol(client, code, "phone")
    resp = client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401


def test_reused_code_is_401(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    _uid, code = _user_code(db, cfg, "ana")
    assert client.post("/auth/enrol", json={"code": code, "label": "phone"}).status_code == 200
    again = client.post("/auth/enrol", json={"code": code, "label": "laptop"})
    assert again.status_code == 401
    assert "detail" in again.json()


def test_revoked_device_token_no_longer_authenticates(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    uid, code = _user_code(db, cfg, "ana")
    token = _enrol(client, code, "phone")
    with db.connect() as conn:
        device_id = list_devices(conn, uid)[0][0]
    _same_uid, headers = bearer_and_user(db, "ana")
    assert client.delete(f"/auth/devices/{device_id}", headers=headers).status_code == 204
    with db.connect() as conn:
        assert authenticate(conn, token) is None


def test_user_cannot_revoke_another_users_device(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    uid_a, code_a = _user_code(db, cfg, "ana")
    token_a = _enrol(client, code_a, "phone")
    _uid_b, headers_b = bearer_and_user(db, "ben")
    with db.connect() as conn:
        device_a = list_devices(conn, uid_a)[0][0]
    resp = client.delete(f"/auth/devices/{device_a}", headers=headers_b)
    assert resp.status_code == 404
    with db.connect() as conn:
        assert authenticate(conn, token_a) is not None
