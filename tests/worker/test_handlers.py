"""The course.generate handler: router-only generation, item drafts as output, failures fail the job."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import course as course_handler
from kata_worker.handlers import course_lesson as course_lesson_handler
from kata_worker.handlers import load_handlers
from kata_worker.providers.base import ProviderError

PAYLOAD = '{"course_id": 3, "concepts": [{"id": 7, "label": "tcp"}]}'
ITEMS = [{"concept_id": 7, "prompt": "What does TCP guarantee?", "answer": "Ordered delivery."}]

pytestmark = pytest.mark.usefixtures("config_example")


@dataclass
class FakeClient:
    """Records the calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)
    error_codes: list[str | None] = field(default_factory=list)
    reported: list[tuple[int, str, str]] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)
        self.error_codes.append(error)

    def report(self, job_id: int, category: str, topic: str) -> None:
        self.reported.append((job_id, category, topic))


def _reply(items: list[dict[str, Any]]) -> str:
    return "\n".join(f"ITEM: {i['concept_id']} | {i['prompt']} | {i['answer']}" for i in items)


def _job() -> Job:
    return Job(id=5, payload=PAYLOAD, kind=course_handler.KIND)


def test_registry_discovers_course_handler() -> None:
    assert load_handlers()[course_handler.KIND] is course_handler.handle


def test_registry_discovers_course_lesson_handler() -> None:
    assert load_handlers()[course_lesson_handler.KIND] is course_lesson_handler.handle


def test_success_posts_item_drafts_as_output_and_sends_course_prompt() -> None:
    local = FakeProvider(name="local", script=[_reply(ITEMS)])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(5, {"items": ITEMS})]
    assert client.failed == []
    assert client.reported == []
    assert local.calls == [(course_handler.COURSE_SYSTEM_PROMPT, PAYLOAD)]


@pytest.mark.parametrize(
    "reply",
    [_reply(ITEMS), f"```\n{_reply(ITEMS)}\n```", f"Here you go:\n{_reply(ITEMS)}"],
)
def test_fenced_or_plain_reply_posts_item_drafts(reply: str) -> None:
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(5, {"items": ITEMS})]
    assert client.failed == []


@pytest.mark.parametrize(
    "reply",
    ["not json", "ITEM: x | a | b", "ITEM: 7 | only two", "Sure, here are items."],
)
def test_unreadable_reply_fails_job(reply: str) -> None:
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.outputs == []


def test_model_error_fails_job_and_posts_no_output() -> None:
    local = FakeProvider(name="local", script=[ProviderError("model down")])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.outputs == []


HOST_TEXT = "relay add-on at http://10.0.0.7:11434/api/chat refused the call"


@pytest.mark.parametrize(
    "code",
    ["relay_offline", "relay_timeout", "model_error", "provider_unavailable"],
    ids=["offline", "timeout", "model_error", "unavailable"],
)
def test_provider_failure_stores_its_reason_code_on_fail(code: str) -> None:
    local = FakeProvider(name="local", script=[ProviderError("model down", code=code)])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.error_codes == [code]
    assert client.outputs == []


def test_decoy_provider_error_with_host_text_stores_only_its_code() -> None:
    local = FakeProvider(name="local", script=[ProviderError(HOST_TEXT)])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.error_codes == ["provider_unavailable"]
    assert "10.0.0.7" not in repr(client.error_codes)
    assert client.outputs == []
