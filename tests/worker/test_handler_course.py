"""The course.generate handler: ITEM lines, retry on a bad reply, parse_error after the last attempt."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_core.trainer.job_kinds import check_drafts
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import course as course_handler
from kata_worker.model_retry import LINE_RETRY_HINT

PAYLOAD = '{"course_id": 3, "concepts": [{"id": 7, "label": "tcp"}]}'
ITEMS = [{"concept_id": 7, "prompt": "What does TCP guarantee?", "answer": "Ordered delivery."}]
ITEM_LINE = "ITEM: 7 | What does TCP guarantee? | Ordered delivery."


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
    return "\n".join(f"ITEM: {i['concept_id']} | {i['prompt']} | {i['answer']}" for i in items)


def test_system_prompt_asks_item_lines_and_keeps_language_rule() -> None:
    prompt = course_handler.COURSE_SYSTEM_PROMPT
    assert "ITEM: <concept id> | <prompt> | <answer>" in prompt
    assert "in the language of the concept labels" in prompt
    assert "Use only the concept ids given in the request" in prompt
    assert "no code fence" in prompt
    assert "description" in prompt and "which sense is meant" in prompt
    assert "{" not in prompt


def test_fenced_reply_posts_items(config_example: None) -> None:
    fenced = f"```\n{_reply(ITEMS)}\n```"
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
    assert LINE_RETRY_HINT in local.calls[1][0]


def test_unreadable_reply_on_every_attempt_fails_with_parse_error(config_example: None) -> None:
    local = FakeProvider(name="local", script=["not json", "not json"])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.error_codes == ["parse_error"]
    assert client.outputs == []
    assert len(local.calls) == 2


def test_parse_drafts_reads_good_lines() -> None:
    reply = f"{ITEM_LINE}\nITEM: 9 | Why use a stack? | Last in, first out."

    assert course_handler.parse_drafts(reply) == [
        {"concept_id": 7, "prompt": "What does TCP guarantee?", "answer": "Ordered delivery."},
        {"concept_id": 9, "prompt": "Why use a stack?", "answer": "Last in, first out."},
    ]


def test_parse_drafts_drops_garbled_lines_and_logs_count(caplog: pytest.LogCaptureFixture) -> None:
    reply = "\n".join(
        [
            ITEM_LINE,
            "ITEM: seven | bad id | answer",
            "ITEM: 8 | missing answer",
            "ITEM: 9 | a | b | c",
            "ITEM: 10 |  | empty prompt",
        ]
    )

    with caplog.at_level(logging.WARNING, logger=course_handler.log.name):
        drafts = course_handler.parse_drafts(reply)

    assert drafts == [
        {"concept_id": 7, "prompt": "What does TCP guarantee?", "answer": "Ordered delivery."}
    ]
    assert "4 ITEM line(s) dropped" in caplog.text
    assert "bad id" not in caplog.text


@pytest.mark.parametrize(
    "reply",
    ["", "not json", "Here are some items.", "ITEM: x | only two"],
    ids=["blank", "json", "prose", "no-usable-line"],
)
def test_parse_drafts_without_usable_item_line_raises(reply: str) -> None:
    with pytest.raises(TypeError):
        course_handler.parse_drafts(reply)


def test_golden_posted_items_serialise_and_pass_core_check() -> None:
    reply = "\n".join(
        [
            "ITEM: 7 | What does TCP guarantee? | Ordered delivery.",
            "ITEM: 7 | Is UDP ordered? | No.",
            "ITEM: 9 | garbled | too | many | fields",
        ]
    )
    drafts = course_handler.parse_drafts(reply)
    posted = json.dumps({"items": drafts}, sort_keys=True)

    assert posted == (
        '{"items": [{"answer": "Ordered delivery.", "concept_id": 7, '
        '"prompt": "What does TCP guarantee?"}, {"answer": "No.", "concept_id": 7, '
        '"prompt": "Is UDP ordered?"}]}'
    )
    assert check_drafts(json.loads(posted), {7}) == drafts
