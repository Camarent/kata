"""Deep health route: database reachable and migrations applied, no content in the answer."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.deps import get_cfg
from kata_core.api.routes import health
from kata_core.config import Config
from kata_core.storage.usage import add_addon_usage
from support.scratch_db import ScratchDatabase

DB_DOWN_SECRET = "hunter2-not-for-clients"
MID_MODEL = "claude-sonnet-5-5"


def _routing_cfg(mid_soft_limit_calls: int) -> Config:
    """Routing sections with one cloud tier "mid" and a call soft limit on it."""
    local = {
        "engine": "local",
        "model": "",
        "deadline_seconds": 45,
        "soft_limit_tokens": 0,
        "soft_limit_calls": 0,
    }
    mid = {
        "engine": "cloud",
        "model": MID_MODEL,
        "deadline_seconds": 90,
        "soft_limit_tokens": 0,
        "soft_limit_calls": mid_soft_limit_calls,
    }
    return Config(
        sections={
            "models": {"local_enabled": False, "cloud_retry_backoff_seconds": 2},
            "model_tiers": {"kata-m": local, "mid": mid},
            "model_chains": {"explain": ["kata-m", "mid"]},
        }
    )


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def test_cloud_usage_sums_mid_rows_of_two_users_and_holds_no_ids(
    client: TestClient, db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(health, "connect", lambda _cfg: db.connect())
    client.app.dependency_overrides[get_cfg] = lambda: _routing_cfg(mid_soft_limit_calls=0)
    today = datetime.now(UTC).date()
    with db.connect() as conn:
        alice = _user(conn, "alice-health")
        bob = _user(conn, "bob-health")
        add_addon_usage(conn, alice, today, MID_MODEL, 10, 20)
        add_addon_usage(conn, bob, today, MID_MODEL, 1, 2)

    resp = client.get("/v1/health/deep")

    assert resp.status_code == 200
    mid = resp.json()["cloud_usage"]["mid"]
    assert set(mid) == {"calls", "input_tokens", "output_tokens", "over_soft_limit"}
    assert resp.json()["cloud_usage"] == {
        "mid": {"calls": 2, "input_tokens": 11, "output_tokens": 22, "over_soft_limit": False}
    }
    assert "alice-health" not in resp.text
    assert "bob-health" not in resp.text
    assert MID_MODEL not in resp.text


def test_soft_limit_reached_is_reported_and_keeps_the_reply_200(
    client: TestClient, db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(health, "connect", lambda _cfg: db.connect())
    client.app.dependency_overrides[get_cfg] = lambda: _routing_cfg(mid_soft_limit_calls=2)
    today = datetime.now(UTC).date()
    with db.connect() as conn:
        add_addon_usage(conn, _user(conn, "carol-health"), today, MID_MODEL, 1, 1)
        add_addon_usage(conn, _user(conn, "dave-health"), today, MID_MODEL, 1, 1)

    resp = client.get("/v1/health/deep")

    assert resp.status_code == 200
    assert resp.json()["cloud_usage"]["mid"]["over_soft_limit"] is True


def test_deep_health_ok_without_auth(
    client: TestClient, db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(health, "connect", lambda _cfg: db.connect())
    client.app.dependency_overrides[get_cfg] = lambda: _routing_cfg(mid_soft_limit_calls=0)

    resp = client.get("/v1/health/deep")

    assert resp.status_code == 200
    assert resp.json() == {
        "status": "ok",
        "checks": {"db": True, "migrations": True},
        "cloud_usage": {
            "mid": {"calls": 0, "input_tokens": 0, "output_tokens": 0, "over_soft_limit": False}
        },
    }


def test_deep_health_db_down_gives_503_without_secret_text(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _unreachable(_cfg: Any) -> psycopg.Connection[Any]:
        raise psycopg.OperationalError(f"password={DB_DOWN_SECRET} host=10.0.0.9")

    monkeypatch.setattr(health, "connect", _unreachable)

    resp = client.get("/v1/health/deep")

    assert resp.status_code == 503
    assert resp.json() == {
        "status": "fail",
        "failed": ["db", "migrations"],
        "checks": {"db": False, "migrations": False},
        "cloud_usage": {},
    }
    assert DB_DOWN_SECRET not in resp.text
    assert "10.0.0.9" not in resp.text


def test_deep_health_unapplied_migration_gives_503(
    client: TestClient, db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.connect() as conn:
        conn.execute(
            "DELETE FROM schema_migrations "
            "WHERE version = (SELECT min(version) FROM schema_migrations)"
        )
    monkeypatch.setattr(health, "connect", lambda _cfg: db.connect())
    client.app.dependency_overrides[get_cfg] = lambda: _routing_cfg(mid_soft_limit_calls=0)

    resp = client.get("/v1/health/deep")

    assert resp.status_code == 503
    assert resp.json() == {
        "status": "fail",
        "failed": ["migrations"],
        "checks": {"db": True, "migrations": False},
        "cloud_usage": {
            "mid": {"calls": 0, "input_tokens": 0, "output_tokens": 0, "over_soft_limit": False}
        },
    }
