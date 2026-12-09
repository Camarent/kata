"""Relay contract v2 models: a neutral request names no model, provider or URL; a result names its engine."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from kata_core.relay.contract import NeutralRequest, NeutralResult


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
