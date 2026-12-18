"""The syllabus.extract handler: routed extraction, modules as output, failures fail the job."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_worker.core_client import CoreClient, CoreError, Job
from kata_worker.handlers import load_handlers
from kata_worker.handlers import syllabus as syllabus_handler
from kata_worker.model_retry import RETRY_HINT
from kata_worker.providers.base import PARSE_ERROR, ProviderError
from kata_worker.providers.router import Router

PAYLOAD = '{"syllabus_id": 4, "text": "Week 1: TCP. Week 2: UDP."}'
MODULES = [
    {"title": "Week 1", "body": "TCP basics."},
    {"title": "Week 2", "body": "UDP basics."},
]
# The bench note's failing shapes (ru, fr, ja): an empty reply, an empty body, a closer missing.
EMPTY_BODY_REPLY = json.dumps(
    {"modules": [{"title": "Week 1", "body": ""}, {"title": "Week 2", "body": "UDP basics."}]}
)
MISSING_CLOSER_REPLY = (
    '{"modules": [{"title": "Week 1", "body": "TCP basics."}, '
    '{"title": "Week 2", "body": "UDP basics."}'
)


@dataclass
class FakeClient:
    """Records the calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)
    fail_codes: list[str | None] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)
        self.fail_codes.append(error)


@dataclass
class CoreErrorRouter:
    """A router whose ledger call fails: route raises CoreError."""

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> None:
        raise CoreError("ledger down")


def _router(providers: dict[str, FakeProvider]) -> Router:
    return fake_router(providers)


def _reply(modules: list[dict[str, Any]]) -> str:
    return json.dumps({"modules": modules})


def _job() -> Job:
    return Job(id=9, payload=PAYLOAD, kind=syllabus_handler.KIND)


def test_registry_discovers_syllabus_handler() -> None:
    assert load_handlers()[syllabus_handler.KIND] is syllabus_handler.handle


def test_success_posts_modules_as_output_and_sends_syllabus_prompt() -> None:
    local = FakeProvider(name="local", script=[_reply(MODULES)])
    client = FakeClient()

    syllabus_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(9, {"modules": MODULES})]
    assert client.failed == []
    assert local.calls == [(syllabus_handler.SYLLABUS_SYSTEM_PROMPT, PAYLOAD)]


def test_valid_three_module_reply_is_accepted_on_first_attempt() -> None:
    three = [*MODULES, {"title": "Week 3", "body": "Routing basics."}]
    local = FakeProvider(name="local", script=[_reply(three)])
    client = FakeClient()

    syllabus_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(9, {"modules": three})]
    assert client.failed == []
    assert len(local.calls) == 1


@pytest.mark.parametrize(
    "reply",
    [
        _reply(MODULES),
        f"```json\n{_reply(MODULES)}\n```",
        f"```\n{_reply(MODULES)}\n```",
    ],
)
def test_fenced_or_plain_reply_posts_modules(reply: str) -> None:
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    syllabus_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(9, {"modules": MODULES})]
    assert client.failed == []


def test_missing_closer_is_repaired_on_first_attempt() -> None:
    local = FakeProvider(name="local", script=[MISSING_CLOSER_REPLY])
    client = FakeClient()

    syllabus_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(9, {"modules": MODULES})]
    assert client.failed == []
    assert len(local.calls) == 1


@pytest.mark.parametrize(
    "bad_reply",
    [
        "",
        EMPTY_BODY_REPLY,
        json.dumps({"modules": []}),
        json.dumps({"modules": [{"title": "  ", "body": "TCP basics."}]}),
        json.dumps({"modules": [{"title": "Week 1", "body": "TCP basics."}, 7]}),
    ],
    ids=["empty_reply", "empty_body", "empty_module_list", "blank_title", "non_object_module"],
)
def test_bad_first_reply_is_retried_and_second_reply_posts_modules(bad_reply: str) -> None:
    local = FakeProvider(name="local", script=[bad_reply, _reply(MODULES)])
    client = FakeClient()

    syllabus_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(9, {"modules": MODULES})]
    assert client.failed == []
    assert len(local.calls) == 2
    assert local.calls[1][0].endswith(RETRY_HINT)


def test_empty_body_on_every_attempt_fails_job_with_parse_error() -> None:
    local = FakeProvider(name="local", script=[EMPTY_BODY_REPLY, EMPTY_BODY_REPLY])
    client = FakeClient()

    syllabus_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == [9]
    assert client.fail_codes == [PARSE_ERROR]
    assert client.outputs == []
    assert len(local.calls) == 2


def test_empty_reply_on_every_attempt_fails_job_with_parse_error() -> None:
    local = FakeProvider(name="local", script=["", "   "])
    client = FakeClient()

    syllabus_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == [9]
    assert client.fail_codes == [PARSE_ERROR]
    assert client.outputs == []


@pytest.mark.parametrize(
    "reply",
    [
        "not json",
        json.dumps({"modules": "nope"}),
        json.dumps(["a"]),
        json.dumps({"modules": [1]}),
        json.dumps({"modules": [{"title": "Week 1"}]}),
        json.dumps({"modules": [{"title": 1, "body": "x"}]}),
    ],
)
def test_unreadable_reply_fails_job(reply: str) -> None:
    local = FakeProvider(name="local", script=[reply, reply])
    client = FakeClient()

    syllabus_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == [9]
    assert client.outputs == []


def test_model_error_fails_job_and_posts_no_output() -> None:
    local = FakeProvider(name="local", script=[ProviderError("model down")])
    client = FakeClient()

    syllabus_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == [9]
    assert client.outputs == []


def test_core_error_propagates_and_does_not_fail_job() -> None:
    client = FakeClient()

    with pytest.raises(CoreError):
        syllabus_handler.handle(_job(), cast(Router, CoreErrorRouter()), cast(CoreClient, client))

    assert client.failed == []
    assert client.outputs == []
