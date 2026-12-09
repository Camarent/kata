"""Relay contract v2 models: a neutral request names no model, provider or URL; a result names its engine."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from kata_core.config import Config
from kata_core.relay.contract import NeutralRequest, NeutralResult
from support.oidc import bearer_and_user, worker_headers
from support.scratch_db import ScratchDatabase


def _request(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "v": 2,
        "target": "local",
        "task_class": "chat",
        "system": "be brief",
        "user": "hi",
        "max_tokens": 64,
    }
    body.update(overrides)
    return body


def test_neutral_request_accepts_the_contract_fields() -> None:
    request = NeutralRequest.model_validate(_request(images=[], temperature=0.2))

    assert request.target == "local"
    assert request.images == []
    assert request.temperature == 0.2


@pytest.mark.parametrize(
    "extra",
    [{"model": "any-model"}, {"provider": "anthropic"}, {"url": "https://example.invalid"}],
    ids=["model", "provider", "url"],
)
def test_neutral_request_refuses_a_model_provider_or_url_key(extra: dict[str, str]) -> None:
    with pytest.raises(ValidationError):
        NeutralRequest.model_validate(_request(**extra))


@pytest.mark.parametrize(
    "overrides",
    [{"v": 1}, {"target": "remote"}, {"max_tokens": 0}],
    ids=["version", "target", "max_tokens"],
)
def test_neutral_request_refuses_a_bad_field(overrides: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        NeutralRequest.model_validate(_request(**overrides))


def test_neutral_result_names_its_engine_and_usage_is_optional() -> None:
    bare = NeutralResult.model_validate({"v": 2, "engine": "cloud", "text": "ok"})
    counted = NeutralResult.model_validate(
        {
            "v": 2,
            "engine": "local",
            "text": "ok",
            "usage": {"input_tokens": 3, "output_tokens": 4, "model": "m"},
        }
    )

    assert bare.usage is None
    assert counted.usage is not None
    assert counted.usage.output_tokens == 4


@pytest.mark.parametrize(
    "body",
    [
        {"v": 2, "engine": "remote", "text": "ok"},
        {"v": 2, "engine": "local", "text": "ok", "model": "m"},
        {
            "v": 2,
            "engine": "local",
            "text": "ok",
            "usage": {"input_tokens": 1, "output_tokens": 1, "model": "m" * 101},
        },
    ],
    ids=["engine", "extra-key", "usage-model-too-long"],
)
def test_neutral_result_refuses_a_bad_engine_or_extra_key(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        NeutralResult.model_validate(body)


@pytest.mark.parametrize(
    "params",
    [{"kind": "relay.chat"}, {}, {"target": "local"}],
    ids=["kind-poll", "bare-poll", "target-without-format"],
)
def test_old_poll_without_format_2_is_400_naming_the_update(
    client: TestClient, db: ScratchDatabase, params: dict[str, str]
) -> None:
    _, ana = bearer_and_user(db, "ana")

    resp = client.get("/relay/next", params=params, headers=ana)

    assert resp.status_code == 400
    assert "update" in resp.json()["detail"]


def test_raw_answer_is_400_naming_the_update(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = client.post(
        "/relay/calls", json={"user_id": ana_id, "request": "hello"}, headers=worker_headers(cfg)
    ).json()["id"]
    lease = client.get("/relay/next", params={"target": "local", "format": 2}, headers=ana).json()[
        "lease_expires_at"
    ]

    resp = client.post(
        f"/relay/{job_id}/result",
        json={"answer": "hi"},
        headers=ana,
        params={"lease_expires_at": lease},
    )

    assert resp.status_code == 400
    assert "update" in resp.json()["detail"]


def test_target_poll_with_format_2_still_leases_the_queued_call(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = client.post(
        "/relay/calls", json={"user_id": ana_id, "request": "hello"}, headers=worker_headers(cfg)
    ).json()["id"]

    resp = client.get("/relay/next", params={"target": "local", "format": 2}, headers=ana)

    assert resp.status_code == 200
    assert (resp.json()["id"], resp.json()["request"]) == (job_id, "hello")
