"""Worker pull loop with a failing local provider and a capped cloud provider: the cloud answers the tag job.

The cloud provider is wrapped by `capped` with the CoreClient as the cost ledger, so the spend and
the cap check go through the job-scoped usage route of the bound job.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from fakes.fake_core import FakeCore
from fakes.fake_provider import FakeProvider
from fakes.fake_token import StaticToken
from kata_core.config import Config, load_config
from kata_worker import core_client
from kata_worker.core_client import CoreClient
from kata_worker.handlers.tag import TAG_CLASS
from kata_worker.loop import run_once
from kata_worker.model import SYSTEM_PROMPT
from kata_worker.providers.base import ProviderError
from kata_worker.providers.cost import capped, cost_micro_usd
from kata_worker.providers.policy import Policy
from kata_worker.providers.router import Router

EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
POLL_ENV = "KATA_WORKER_POLL_INTERVAL_SECONDS"
CLOUD_MODEL = "claude-haiku-5-5"
UNUSED_MODEL_URL = "http://127.0.0.1:9"  # both providers are in-process fakes
TAG_PAYLOAD = "pasta recipe text"


@pytest.fixture
def core_token(monkeypatch: pytest.MonkeyPatch, fake_core: FakeCore) -> str:
    """The worker's default token source hands out the fake core's token (no OAuth server here)."""
    monkeypatch.setattr(
        core_client, "worker_token_source", lambda _cfg: StaticToken(fake_core.token)
    )
    return fake_core.token


def _config(core_url: str) -> Config:
    """The example config with the core pointed at the fake core via env."""
    env = {
        "KATA_WORKER_CORE_URL": core_url,
        "KATA_MODEL_BASE_URL": UNUSED_MODEL_URL,
        POLL_ENV: "1",
    }
    return load_config(path=EXAMPLE_CONFIG, env=env)


def _tag_reply(category: str, topic: str) -> str:
    return json.dumps({"category": category, "topic": topic})


def _cloud_tag_policy(cfg: Config) -> Policy:
    """Policy with the cloud token set and the anthropic provider allowed to run tag."""
    sections = dict(cfg.sections)
    sections["provider_anthropic"] = {
        **cfg.sections["provider_anthropic"],
        "task_classes": TAG_CLASS,
    }
    key_env = str(cfg.get("provider_anthropic", "api_key_env"))
    return Policy.from_config(Config(sections=sections), {key_env: "test-key"})


def _route(
    cfg: Config,
    client: CoreClient,
    local: FakeProvider,
    cloud: FakeProvider,
    log: Callable[[str], None],
    cost_log: Callable[[str], None] = lambda _line: None,
) -> Router:
    """Local first, then the cloud wrapped by `capped` with the client as the cost ledger."""
    return Router(
        {TAG_CLASS: ("local", "anthropic")},
        {
            "local": local,
            "anthropic": capped(cloud, client, CLOUD_MODEL, cfg, cost_log),
        },
        _cloud_tag_policy(cfg),
        log,
    )


def _requests(fake_core: FakeCore, method: str) -> list[tuple[str, bytes]]:
    """(path without query, body) of every request of `method`, in call order."""
    return [(urlsplit(r.path).path, r.body) for r in fake_core.requests if r.method == method]


def test_tag_job_completes_via_cloud_after_local_fails_and_spend_lands_on_job(
    fake_core: FakeCore, core_token: str
) -> None:
    cfg = _config(fake_core.url)
    reply = _tag_reply("food", "pasta")
    fake_core.enqueue({"id": 9, "payload": TAG_PAYLOAD, "lease_expires_at": "lease-9"})
    client = CoreClient(cfg, token_source=StaticToken(core_token))
    local = FakeProvider(name="local", script=[ProviderError("local down")])
    cloud = FakeProvider(name="anthropic", is_cloud=True, script=[reply])

    assert run_once(client, _route(cfg, client, local, cloud, [].append)) is True

    assert local.calls == [(SYSTEM_PROMPT, TAG_PAYLOAD)]
    assert cloud.calls == [(SYSTEM_PROMPT, TAG_PAYLOAD)]
    expected_cost = cost_micro_usd(CLOUD_MODEL, SYSTEM_PROMPT + TAG_PAYLOAD, reply)
    assert fake_core.job_usage_total(9) == expected_cost
    assert _requests(fake_core, "POST") == [
        ("/jobs/9/usage", json.dumps({"micro_usd": expected_cost}).encode()),
        ("/jobs/9/result", json.dumps({"category": "food", "topic": "pasta"}).encode()),
    ]
    # the cap check reads the bound job's usage route, never the owner's account route
    gets = [path for path, _ in _requests(fake_core, "GET")]
    assert "/jobs/9/usage" in gets
    assert "/usage" not in gets


def test_cap_reached_fails_job_with_reason_and_cloud_is_not_called(
    fake_core: FakeCore, core_token: str
) -> None:
    cfg = _config(fake_core.url)
    cap = int(cfg.get("cost", "cap_micro_usd"))
    fake_core.add_job_usage(9, cap)  # today's spend already at the cap
    fake_core.enqueue({"id": 9, "payload": TAG_PAYLOAD, "lease_expires_at": "lease-9"})
    client = CoreClient(cfg, token_source=StaticToken(core_token))
    local = FakeProvider(name="local", script=[ProviderError("local down")])
    cloud = FakeProvider(name="anthropic", is_cloud=True, script=[_tag_reply("food", "pasta")])
    router_log: list[str] = []
    cost_log: list[str] = []

    route = _route(cfg, client, local, cloud, router_log.append, cost_log.append)
    assert run_once(client, route) is True

    assert cloud.calls == []
    assert any("CapReached" in line for line in router_log)
    assert any("cost cap reached" in line for line in cost_log)
    assert _requests(fake_core, "POST") == [
        (
            "/jobs/9/fail",
            json.dumps(
                {
                    "error": "provider_unavailable",
                    "detail": [
                        {"provider": "local", "outcome": "model_error"},
                        {"provider": "anthropic", "outcome": "model_error"},
                    ],
                }
            ).encode(),
        ),
    ]
