"""API usage: POST /usage records the caller's spend for today, GET /usage reads it back per user."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.storage.usage import add_addon_usage
from support.oidc import bearer_and_user, bearer_for
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock


def _token_for(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    """Create user `name`, sign in the user, return the bearer header for it."""
    return bearer_for(db, name)


def _seed_addon(
    db: ScratchDatabase,
    user_id: int,
    model: str,
    input_tokens: int,
    output_tokens: int,
    cache_creation: int = 0,
    cache_read: int = 0,
) -> None:
    """Seed an add-on usage row for today (UTC) straight through storage, as the job route does."""
    with db.connect() as conn:
        add_addon_usage(
            conn,
            user_id,
            datetime.now(UTC).date(),
            model,
            input_tokens,
            output_tokens,
            cache_creation,
            cache_read,
        )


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


def test_addon_read_groups_rows_by_model(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    uid, a = bearer_and_user(db, "ana")
    _seed_addon(db, uid, "model-a", 100, 40, cache_read=7)
    _seed_addon(db, uid, "model-a", 100, 40, cache_read=7)
    _seed_addon(db, uid, "model-b", 3, 4)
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


def test_month_route_sums_the_callers_rows(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    uid, a = bearer_and_user(db, "ana")
    other_uid, _ = bearer_and_user(db, "ben")
    _seed_addon(db, uid, "model-a", 100, 40, cache_read=7)
    _seed_addon(db, uid, "model-a", 100, 40, cache_read=7)
    _seed_addon(db, uid, "model-b", 3, 4)
    _seed_addon(db, other_uid, "model-a", 999, 999)
    resp = client.get("/usage/month", headers=a)
    assert resp.status_code == 200
    body = resp.json()
    assert body["month"] == datetime.now(UTC).strftime("%Y-%m")
    assert body["addon"] == [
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


def test_month_route_is_empty_without_rows(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    _, a = bearer_and_user(db, "ana")
    body = client.get("/usage/month", headers=a).json()
    assert body == {"month": datetime.now(UTC).strftime("%Y-%m"), "addon": []}


def test_addon_usage_leaves_server_spend_alone(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    uid, a = bearer_and_user(db, "ana")
    _seed_addon(db, uid, "m", 5, 5)
    body = client.get("/usage", headers=a).json()
    assert body["micro_usd"] == 0
    assert body["calls"] == 0
    assert body["addon"][0]["calls"] == 1
