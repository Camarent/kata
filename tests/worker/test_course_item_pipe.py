"""The ITEM pipe rule of course.generate: a spaced pipe inside a prompt or answer drops the line; an unspaced pipe stays."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import course as course_handler

PAYLOAD = '{"course_id": 3, "concepts": [{"id": 7, "label": "tcp"}]}'
GOOD_LINE = "ITEM: 7 | What does TCP guarantee? | Ordered delivery."
SPACED_PIPE_IN_ANSWER = "ITEM: 7 | What is a queue? | First in | first out"
SPACED_PIPE_IN_PROMPT = "ITEM: 7 | Pick A | B | C. | Any one of them."
UNSPACED_PIPE_IN_ANSWER = "ITEM: 7 | What does a|b mean in a shell? | A pipe, a|b."
GOOD_DRAFT = {"concept_id": 7, "prompt": "What does TCP guarantee?", "answer": "Ordered delivery."}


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


def test_spaced_pipe_in_answer_drops_that_line_and_keeps_the_good_one() -> None:
    reply = "\n".join([GOOD_LINE, SPACED_PIPE_IN_ANSWER])

    drafts = course_handler.parse_drafts(reply)

    assert drafts == [GOOD_DRAFT]


def test_spaced_pipe_in_prompt_drops_that_line_and_keeps_the_good_one() -> None:
    reply = "\n".join([GOOD_LINE, SPACED_PIPE_IN_PROMPT])

    drafts = course_handler.parse_drafts(reply)

    assert drafts == [GOOD_DRAFT]


def test_spaced_pipe_drops_are_counted_in_the_log(caplog: pytest.LogCaptureFixture) -> None:
    reply = "\n".join([GOOD_LINE, SPACED_PIPE_IN_ANSWER, SPACED_PIPE_IN_PROMPT])

    with caplog.at_level(logging.WARNING, logger=course_handler.log.name):
        course_handler.parse_drafts(reply)

    assert "2 ITEM line(s) dropped" in caplog.text


def test_unspaced_pipe_in_answer_stays_in_the_answer() -> None:
    drafts = course_handler.parse_drafts(UNSPACED_PIPE_IN_ANSWER)

    assert drafts == [
        {
            "concept_id": 7,
            "prompt": "What does a|b mean in a shell?",
            "answer": "A pipe, a|b.",
        }
    ]


def test_system_prompt_says_a_pipe_inside_an_item_has_no_spaces_around_it() -> None:
    assert "write a pipe with no spaces around it" in course_handler.COURSE_SYSTEM_PROMPT


def test_reply_of_only_spaced_pipe_lines_is_retried_then_fails_with_parse_error(
    config_example: None,
) -> None:
    reply = "\n".join([SPACED_PIPE_IN_ANSWER, SPACED_PIPE_IN_PROMPT])
    local = FakeProvider(name="local", script=[reply, reply])
    client = FakeClient()

    course_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.error_codes == ["parse_error"]
    assert client.outputs == []
    assert len(local.calls) == 2
