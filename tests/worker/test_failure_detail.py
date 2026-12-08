"""Failure detail: each router outcome maps to its fixed word, no message text leaks, fail posts detail."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import pytest
from fakes.fake_core import FakeCore
from fakes.fake_provider import FakeProvider
from fakes.fake_token import StaticToken
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.core_client import CoreClient
from kata_worker.providers.base import (
    ProviderError,
    ProviderUnreachable,
    failure_detail,
)
from kata_worker.providers.policy import Policy
from kata_worker.providers.router import RouteExhausted, Router

SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."
EXPLAIN = "explain"
IMAGE = ("image/png", b"\x89PNG-data")
AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP"
TOKEN = {"KATA_ANTHROPIC_API_KEY": "test-key"}


class _UnavailableProvider(FakeProvider):
    """A provider that reports itself unusable; the router skips it without a call."""

    def is_available(self) -> bool:
        return False


def _router(
    chains: dict[str, tuple[str, ...]],
    providers: dict[str, Any],
    cloud: bool = True,
) -> Router:
    config = load_config(EXAMPLE_PATH, env={})
    policy = Policy.from_config(config, TOKEN if cloud else {})
    return Router(chains, providers, policy, [].append)


def _local(script: list[str | ProviderError] | None = None) -> FakeProvider:
    return FakeProvider(name="local", script=script or [])


def _exhausted(router: Router, task_class: str, with_images: bool) -> RouteExhausted:
    with pytest.raises(RouteExhausted) as caught:
        if with_images:
            router.route_vision(task_class, SYSTEM, USER, [IMAGE])
        else:
            router.route(task_class, SYSTEM, USER)
    return caught.value


OUTCOME_CASES = [
    pytest.param(
        lambda: _router({EXPLAIN: ("local",)}, {}),
        EXPLAIN,
        False,
        "not_configured",
        id="not_configured",
    ),
    pytest.param(
        lambda: _router(
            {EXPLAIN: ("local",)},
            {"local": FakeProvider(name="local", is_cloud=True)},
            cloud=False,
        ),
        EXPLAIN,
        False,
        "class_not_allowed",
        id="class_not_allowed",
    ),
    pytest.param(
        lambda: _router({EXPLAIN: ("local",)}, {"local": _UnavailableProvider(name="local")}),
        EXPLAIN,
        False,
        "skipped",
        id="skipped",
    ),
    pytest.param(
        lambda: _router({EXPLAIN: ("local",)}, {"local": _local()}),
        EXPLAIN,
        True,
        "no_vision",
        id="no_vision",
    ),
    pytest.param(
        lambda: _router(
            {EXPLAIN: ("local",)},
            {"local": _local([ProviderUnreachable("timed out", code="relay_timeout")])},
        ),
        EXPLAIN,
        False,
        "timeout",
        id="timeout",
    ),
    pytest.param(
        lambda: _router({EXPLAIN: ("local",)}, {"local": _local([ProviderUnreachable("refused")])}),
        EXPLAIN,
        False,
        "unreachable",
        id="unreachable",
    ),
    pytest.param(
        lambda: _router(
            {EXPLAIN: ("local",)}, {"local": _local([ProviderError("no key", code="no_cloud_key")])}
        ),
        EXPLAIN,
        False,
        "no_cloud_key",
        id="no_cloud_key",
    ),
    pytest.param(
        lambda: _router({EXPLAIN: ("local",)}, {"local": _local([ProviderError("bad reply")])}),
        EXPLAIN,
        False,
        "model_error",
        id="model_error",
    ),
]


@pytest.mark.parametrize(("build", "task_class", "with_images", "outcome"), OUTCOME_CASES)
def test_each_router_outcome_maps_to_its_fixed_word(
    build: Callable[[], Router], task_class: str, with_images: bool, outcome: str
) -> None:
    router = build()

    exc = _exhausted(router, task_class, with_images)

    assert failure_detail(exc) == [{"provider": "local", "outcome": outcome}]


def test_detail_lists_every_chain_provider_in_chain_order() -> None:
    chains = {EXPLAIN: ("anthropic", "local")}
    router = _router(chains, {"local": _local([ProviderError("bad reply")])})

    exc = _exhausted(router, EXPLAIN, False)

    assert failure_detail(exc) == [
        {"provider": "anthropic", "outcome": "not_configured"},
        {"provider": "local", "outcome": "model_error"},
    ]


@pytest.mark.parametrize(
    "error",
    [ValueError("boom"), RuntimeError("boom")],
    ids=["value_error", "runtime_error"],
)
def test_failure_detail_is_empty_for_any_other_exception(error: Exception) -> None:
    assert failure_detail(error) == []


def test_failure_detail_is_empty_for_a_single_provider_error() -> None:
    assert failure_detail(ProviderError("bad reply")) == []


def test_failure_detail_holds_no_key_prompt_or_path_from_the_error_message() -> None:
    message = f"key {AWS_KEY} prompt {USER} at /home/cam/secrets.txt"
    router = _router({EXPLAIN: ("local",)}, {"local": _local([ProviderError(message)])})

    exc = _exhausted(router, EXPLAIN, False)
    text = json.dumps(failure_detail(exc))

    assert failure_detail(exc) == [{"provider": "local", "outcome": "model_error"}]
    for leaked in (AWS_KEY, USER, "/home"):
        assert leaked not in text


def _worker_config(core_url: str) -> Config:
    worker = {
        "core_url": core_url,
        "core_hosts": [],
        "request_timeout_seconds": 5,
        "poll_interval_seconds": 1,
    }
    return Config(sections={"worker": worker})


def test_fail_posts_detail_beside_error_when_given(fake_core: FakeCore) -> None:
    client = CoreClient(_worker_config(fake_core.url), token_source=StaticToken(fake_core.token))
    detail = [{"provider": "local", "outcome": "model_error"}]

    client.fail(7, "model_error", detail)
    client.fail(8, "model_error")

    with_detail, without_detail = fake_core.requests
    assert json.loads(with_detail.body) == {"error": "model_error", "detail": detail}
    assert json.loads(without_detail.body) == {"error": "model_error"}
