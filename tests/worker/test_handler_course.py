"""The course.generate handler: language line in the prompt, retry on a bad reply, parse_error after the last attempt."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, cast

from fakes.fake_provider import FakeProvider, fake_router
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import course as course_handler
from kata_worker.model_retry import RETRY_HINT

PAYLOAD = '{"course_id": 3, "concepts": [{"id": 7, "label": "tcp"}]}'
ITEMS = [{"concept_id": 7, "prompt": "What does TCP guarantee?", "answer": "Ordered delivery."}]


@dataclass
class FakeClient:
    """Records the output and the fail calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)
    error_codes: list[str | None] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(self, job_id: int, error: str | None = None, detail: Any = None) -> None:
        self.failed.append(job_id)
        self.error_codes.append(error)


def _job() -> Job:
    return Job(id=5, payload=PAYLOAD, kind=course_handler.KIND)


def _reply(items: list[dict[str, Any]]) -> str:
    return json.dumps({"items": items})


def test_system_prompt_asks_answer_in_concept_label_language() -> None:
    assert "in the language of the concept labels" in course_handler.COURSE_SYSTEM_PROMPT


def test_fenced_reply_with_missing_closer_posts_items(config_example: None) -> None:
    fenced = f'```json\n{{"items": {json.dumps(ITEMS)}\n```'
    local = FakeProvider(name="local", script=[fenced])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(5, {"items": ITEMS})]
    assert client.failed == []
    assert len(local.calls) == 1


def test_empty_reply_is_retried_then_posts_items(config_example: None) -> None:
    local = FakeProvider(name="local", script=["", _reply(ITEMS)])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(5, {"items": ITEMS})]
    assert client.failed == []
    assert len(local.calls) == 2
    assert RETRY_HINT in local.calls[1][0]


def test_unreadable_reply_on_every_attempt_fails_with_parse_error(config_example: None) -> None:
    local = FakeProvider(name="local", script=["not json", "not json"])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.error_codes == ["parse_error"]
    assert client.outputs == []
    assert len(local.calls) == 2
