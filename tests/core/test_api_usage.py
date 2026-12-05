"""API usage: POST /usage records the caller's spend for today, GET /usage reads it back per user."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi.testclient import TestClient
from kata_core.config import Config
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock


def _token_for(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    """Create user `name`, sign in the user, return the bearer header for it."""
    return bearer_for(db, name)


def test_record_twice_then_read_sums(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    a = _token_for(client, db, cfg, "ana")
    assert client.post("/usage", json={"micro_usd": 1500}, headers=a).status_code == 204
    assert client.post("/usage", json={"micro_usd": 2500}, headers=a).status_code == 204
    resp = client.get("/usage", headers=a)
    assert resp.status_code == 200
    body = resp.json()
    assert body["day"] == datetime.now(UTC).date().isoformat()
    assert body["micro_usd"] == 4000
    assert body["calls"] == 2


def test_other_user_sees_zeros_while_a_has_spend(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    b = _token_for(client, db, cfg, "ben")
    assert client.post("/usage", json={"micro_usd": 900}, headers=a).status_code == 204
    assert client.get("/usage", headers=a).json()["micro_usd"] == 900
    b_body = client.get("/usage", headers=b).json()
    assert b_body["micro_usd"] == 0
    assert b_body["calls"] == 0


def test_no_token_is_401(client: TestClient) -> None:
    assert client.get("/usage").status_code == 401
    assert client.post("/usage", json={"micro_usd": 1}).status_code == 401


def test_negative_spend_is_422(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    a = _token_for(client, db, cfg, "ana")
    resp = client.post("/usage", json={"micro_usd": -1}, headers=a)
    assert resp.status_code == 422
    assert client.get("/usage", headers=a).json()["calls"] == 0


def test_addon_record_then_read_by_model(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    body = {
        "model": "model-a",
        "input_tokens": 100,
        "output_tokens": 40,
        "cache_read_input_tokens": 7,
    }
    assert client.post("/usage/addon", json=body, headers=a).status_code == 204
    assert client.post("/usage/addon", json=body, headers=a).status_code == 204
    other = {"model": "model-b", "input_tokens": 3, "output_tokens": 4}
    assert client.post("/usage/addon", json=other, headers=a).status_code == 204
    resp = client.get("/usage", headers=a).json()
    assert resp["addon"] == [
        {
            "model": "model-a",
            "input_tokens": 200,
            "output_tokens": 80,
            "cache_creation_input_tokens": 0,
            "cache_read_input_tokens": 14,
            "calls": 2,
        },
        {
            "model": "model-b",
            "input_tokens": 3,
            "output_tokens": 4,
            "cache_creation_input_tokens": 0,
            "cache_read_input_tokens": 0,
            "calls": 1,
        },
    ]


def test_addon_usage_leaves_server_spend_alone(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    assert (
        client.post(
            "/usage/addon", json={"model": "m", "input_tokens": 5, "output_tokens": 5}, headers=a
        ).status_code
        == 204
    )
    body = client.get("/usage", headers=a).json()
    assert body["micro_usd"] == 0
    assert body["calls"] == 0


def test_addon_negative_tokens_is_422(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    a = _token_for(client, db, cfg, "ana")
    resp = client.post(
        "/usage/addon", json={"model": "m", "input_tokens": -1, "output_tokens": 0}, headers=a
    )
    assert resp.status_code == 422
    assert client.get("/usage", headers=a).json()["addon"] == []


def test_addon_no_token_is_401(client: TestClient) -> None:
    assert (
        client.post(
            "/usage/addon", json={"model": "m", "input_tokens": 1, "output_tokens": 1}
        ).status_code
        == 401
    )
