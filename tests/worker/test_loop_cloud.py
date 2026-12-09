"""Worker pull loop with a cloud target: the cloud provider answers the tag job and posts its result.

The router sends the task class to its target once; the engine behind the cloud target owns the
fall-through, the cost and the cap, so the worker only posts the reply.
"""

from __future__ import annotations

import json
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
from kata_worker.providers.router import Router

EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
POLL_ENV = "KATA_WORKER_POLL_INTERVAL_SECONDS"
UNUSED_MODEL_URL = "http://127.0.0.1:9"  # the provider is an in-process fake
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


def _requests(fake_core: FakeCore, method: str) -> list[tuple[str, bytes]]:
    """(path without query, body) of every request of `method`, in call order."""
    return [(urlsplit(r.path).path, r.body) for r in fake_core.requests if r.method == method]


def test_tag_job_completes_on_cloud_target_and_posts_result(
    fake_core: FakeCore, core_token: str
) -> None:
    cfg = _config(fake_core.url)
    cloud = FakeProvider(name="cloud", is_cloud=True, script=[_tag_reply("food", "pasta")])
    router = Router({TAG_CLASS: "cloud"}, {"cloud": cloud}, [].append)
    fake_core.enqueue({"id": 9, "payload": TAG_PAYLOAD, "lease_expires_at": "lease-9"})
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, router) is True

    assert cloud.calls == [(SYSTEM_PROMPT, TAG_PAYLOAD)]
    assert _requests(fake_core, "POST") == [
        ("/jobs/9/result", json.dumps({"category": "food", "topic": "pasta"}).encode()),
    ]
