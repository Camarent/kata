"""The study.ask handler: allow-listed study classes routed, reply as output, other classes refused."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import load_handlers
from kata_worker.handlers import study_ask as study_handler
from kata_worker.providers.router import Router, build_router

PROMPT = "Explain the study point in one line."
REPLY = "Study point: retrieve before rereading."
DISALLOWED_CLASS = "tag"


@dataclass
class FakeClient:
    """Records the calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(
        self,
        job_id: int,
        error: str | None = None,
        detail: list[dict[str, str]] | None = None,
    ) -> None:
        self.failed.append(job_id)


class _RelayAbsent:
    """Stands in for the relay: build_router only passes it to the client providers, never calls it."""


def _payload(task_class: str, prompt: str = PROMPT) -> str:
    return json.dumps({"task_class": task_class, "prompt": prompt})


def _job(payload: str) -> Job:
    return Job(id=9, payload=payload, kind=study_handler.KIND)


def _router(providers: dict[str, FakeProvider]) -> Router:
    return fake_router(providers)


def _config_with_local_enabled(local_enabled: bool) -> Config:
    cfg = load_config(EXAMPLE_PATH, env={})
    models = {**cfg.sections["models"], "local_enabled": local_enabled}
    return Config(sections={**cfg.sections, "models": models})


def _build(cfg: Config) -> Router:
    return build_router(cfg, cast(CoreClient, _RelayAbsent()))


def test_registry_discovers_study_ask_handler() -> None:
    assert load_handlers()["study.ask"] is study_handler.handle


def test_allow_list_holds_only_study_classes() -> None:
    assert study_handler.STUDY_CLASSES == ("study_quick", "tutor")


@pytest.mark.parametrize("task_class", study_handler.STUDY_CLASSES)
def test_success_posts_reply_as_output(task_class: str) -> None:
    local = FakeProvider(name="local", script=[REPLY])
    client = FakeClient()

    study_handler.handle(
        _job(_payload(task_class)), _router({"local": local}), cast(CoreClient, client)
    )

    assert client.outputs == [(9, {"raw": REPLY})]
    assert client.failed == []
    assert local.calls == [("", PROMPT)]


def test_disallowed_class_fails_job_without_provider_call() -> None:
    local = FakeProvider(name="local", script=[REPLY])
    client = FakeClient()

    study_handler.handle(
        _job(_payload(DISALLOWED_CLASS)), _router({"local": local}), cast(CoreClient, client)
    )

    assert client.failed == [9]
    assert client.outputs == []
    assert local.calls == []


@pytest.mark.parametrize(
    "payload",
    [
        json.dumps({"task_class": "tutor"}),
        json.dumps({"task_class": 3, "prompt": PROMPT}),
        json.dumps(["tutor", PROMPT]),
        "not json",
    ],
    ids=["no-prompt", "class-not-text", "not-object", "not-json"],
)
def test_malformed_payload_fails_job_and_never_routes(payload: str) -> None:
    local = FakeProvider(name="local", script=[REPLY])
    client = FakeClient()

    study_handler.handle(_job(payload), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == [9]
    assert client.outputs == []
    assert local.calls == []


@pytest.mark.parametrize("task_class", study_handler.STUDY_CLASSES)
def test_local_enabled_targets_first_chain_engine(task_class: str) -> None:
    router = _build(_config_with_local_enabled(True))

    assert router.target_of(task_class) == "local"


@pytest.mark.parametrize("task_class", study_handler.STUDY_CLASSES)
def test_local_disabled_targets_cloud(task_class: str) -> None:
    router = _build(_config_with_local_enabled(False))

    assert router.target_of(task_class) == "cloud"
