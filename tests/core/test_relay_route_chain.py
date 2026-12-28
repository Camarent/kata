"""The `route` of a `?target=` lease and the attempts of a fail post, over HTTP against a real migrated Postgres.

The route is the chain of the leased request's task class from `[model_chains]`, with the local tiers dropped
while `[models] local_enabled` is off. The config is the example file with only `local_enabled` changed per test.
"""

from __future__ import annotations

import logging
from collections.abc import Generator
from contextlib import contextmanager
from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.api.deps import get_cfg
from kata_core.config import EXAMPLE_PATH, Config, load_config
from support.oidc import bearer_and_user, worker_headers
from support.scratch_db import ScratchDatabase

ROUTE_LOGGER = "kata_core.api.routes.relay"


def _with_local_enabled(enabled: bool) -> Config:
    base = load_config(EXAMPLE_PATH, env={})
    models = {**base.sections["models"], "local_enabled": enabled}
    return Config(sections={**base.sections, "models": models})


def _with_over_budget_chain() -> Config:
    # mid alone takes 300 s, so the scan_extract chain is over ANSWER_BUDGET_SECONDS and the table is unusable.
    base = load_config(EXAMPLE_PATH, env={})
    tiers = base.sections["model_tiers"]
    return Config(
        sections={
            **base.sections,
            "model_tiers": {**tiers, "mid": {**tiers["mid"], "deadline_seconds": 300}},
        }
    )


@contextmanager
def _config_override(client: TestClient, cfg_for_request: Config) -> Generator[None]:
    client.app.dependency_overrides[get_cfg] = lambda: cfg_for_request
    try:
        yield
    finally:
        client.app.dependency_overrides.pop(get_cfg, None)


def _neutral(target: str, task_class: str) -> dict[str, Any]:
    return {
        "v": 2,
        "target": target,
        "task_class": task_class,
        "system": "extract",
        "user": "text",
        "max_tokens": 10,
    }


def _queue_scan_extract(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> tuple[int, dict[str, str]]:
    ana_id, ana = bearer_and_user(db, "ana")
    resp = client.post(
        "/relay/calls",
        json={
            "user_id": ana_id,
            "request": _neutral("cloud", "scan_extract"),
            "target": "cloud",
        },
        headers=worker_headers(cfg),
    )
    assert resp.status_code == 200
    return ana_id, ana


def _lease(client: TestClient, headers: dict[str, str]) -> dict[str, Any]:
    resp = client.get("/relay/next", params={"target": "cloud", "format": 2}, headers=headers)
    assert resp.status_code == 200
    body: dict[str, Any] = resp.json()
    return body


def test_cloud_lease_with_local_disabled_routes_through_mid_only(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    _, ana = _queue_scan_extract(client, db, cfg)

    with _config_override(client, _with_local_enabled(False)):
        body = _lease(client, ana)

    assert body["route"] == {
        "level": "strong",
        "entries": [
            {
                "tier": "mid",
                "engine": "cloud",
                "deadline_ms": 90000,
            }
        ],
        "cloud_retry_backoff_ms": 2000,
    }


def test_leased_route_holds_level_and_no_configured_model_name(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    _, ana = _queue_scan_extract(client, db, cfg)

    with _config_override(client, _with_local_enabled(True)):
        resp = client.get("/relay/next", params={"target": "cloud", "format": 2}, headers=ana)

    assert resp.status_code == 200
    assert "claude-sonnet-5-6" not in resp.text
    assert "claude-haiku-5-5" not in resp.text
    assert resp.json()["route"]["level"] == "strong"


def test_tag_call_leases_with_quick_level(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    resp = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": _neutral("cloud", "tag"), "target": "cloud"},
        headers=worker_headers(cfg),
    )
    assert resp.status_code == 200

    with _config_override(client, _with_local_enabled(True)):
        body = _lease(client, ana)

    assert body["route"]["level"] == "quick"


def test_class_with_chain_but_no_level_gets_no_route_and_still_leases(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    base = _with_local_enabled(True)
    chains = {**base.sections["model_chains"], "mystery": ["kata-l", "low"]}
    no_level_cfg = Config(sections={**base.sections, "model_chains": chains})
    ana_id, ana = bearer_and_user(db, "ana")
    resp = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": _neutral("cloud", "mystery"), "target": "cloud"},
        headers=worker_headers(cfg),
    )
    assert resp.status_code == 200

    with _config_override(client, no_level_cfg):
        body = _lease(client, ana)

    assert body["id"] == resp.json()["id"]
    assert body["route"] is None


def test_cloud_lease_with_local_enabled_routes_kata_m_then_mid(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    _, ana = _queue_scan_extract(client, db, cfg)

    with _config_override(client, _with_local_enabled(True)):
        body = _lease(client, ana)

    assert [entry["tier"] for entry in body["route"]["entries"]] == ["kata-m", "mid"]
    assert body["route"]["entries"][0]["engine"] == "local"


def test_fail_with_all_failed_and_two_attempts_is_stored_and_logged(
    client: TestClient, db: ScratchDatabase, cfg: Config, caplog: Any
) -> None:
    ana_id, ana = _queue_scan_extract(client, db, cfg)
    with _config_override(client, _with_local_enabled(True)):
        body = _lease(client, ana)
    job_id = body["id"]
    attempts = [
        {"tier": "kata-m", "reason": "local_timeout"},
        {"tier": "mid", "reason": "cloud_error"},
    ]

    with caplog.at_level(logging.INFO, logger=ROUTE_LOGGER):
        resp = client.post(
            f"/relay/{job_id}/fail",
            json={"reason": "all_failed", "attempts": attempts},
            headers=ana,
            params={"lease_expires_at": body["lease_expires_at"]},
        )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 204
    assert status.json()["output"]["reason"] == "all_failed"
    assert status.json()["output"]["attempts"] == attempts
    messages = [record.getMessage() for record in caplog.records if record.name == ROUTE_LOGGER]
    assert messages == [
        f"relay call {job_id} failed reason=all_failed engine=cloud "
        "attempts=kata-m=local_timeout,mid=cloud_error"
    ]


def test_lease_with_unusable_routing_table_is_200_without_route(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    _, ana = _queue_scan_extract(client, db, cfg)

    with _config_override(client, _with_over_budget_chain()):
        body = _lease(client, ana)

    assert body["route"] is None
    assert body["request"]


def test_lease_of_class_without_chain_is_200_without_route(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    queued = client.post(
        "/relay/calls",
        json={
            "user_id": ana_id,
            "request": _neutral("cloud", "no_such_class"),
            "target": "cloud",
        },
        headers=worker_headers(cfg),
    )
    assert queued.status_code == 200

    body = _lease(client, ana)

    assert body["route"] is None
    assert body["request"]


def test_answer_with_attempts_is_logged_as_answered(
    client: TestClient, db: ScratchDatabase, cfg: Config, caplog: Any
) -> None:
    _, ana = _queue_scan_extract(client, db, cfg)
    with _config_override(client, _with_local_enabled(True)):
        body = _lease(client, ana)
    job_id = body["id"]

    with caplog.at_level(logging.INFO, logger=ROUTE_LOGGER):
        resp = client.post(
            f"/relay/{job_id}/result",
            json={
                "result": {"v": 2, "engine": "cloud", "text": "hi", "usage": None},
                "attempts": [{"tier": "kata-m", "reason": "local_timeout"}],
            },
            headers=ana,
            params={"lease_expires_at": body["lease_expires_at"]},
        )

    assert resp.status_code == 204
    messages = [record.getMessage() for record in caplog.records if record.name == ROUTE_LOGGER]
    assert messages == [f"relay call {job_id} answered engine=cloud attempts=kata-m=local_timeout"]


@pytest.mark.parametrize(
    "tier",
    ["x\nrelay call 1 answered engine=cloud attempts=none", "Kata-M", "a" * 41],
    ids=["newline-forged-log-line", "uppercase", "over-40-chars"],
)
def test_fail_with_tier_name_outside_the_pattern_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config, tier: str
) -> None:
    _, ana = _queue_scan_extract(client, db, cfg)
    body = _lease(client, ana)

    resp = client.post(
        f"/relay/{body['id']}/fail",
        json={"reason": "all_failed", "attempts": [{"tier": tier, "reason": "cloud_error"}]},
        headers=ana,
        params={"lease_expires_at": body["lease_expires_at"]},
    )

    assert resp.status_code == 422


def test_fail_with_five_attempts_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    _, ana = _queue_scan_extract(client, db, cfg)
    body = _lease(client, ana)
    attempts = [{"tier": "mid", "reason": "cloud_error"}] * 5

    resp = client.post(
        f"/relay/{body['id']}/fail",
        json={"reason": "all_failed", "attempts": attempts},
        headers=ana,
        params={"lease_expires_at": body["lease_expires_at"]},
    )

    assert resp.status_code == 422
