"""The quiz.generate handler: routed quiz prompt, raw reply as output, failures fail the job."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_core.quiz import questions as core_questions
from kata_core.quiz.questions import QuizShapeError, parse_questions
from kata_worker.core_client import CoreClient, CoreError, Job
from kata_worker.handlers import load_handlers
from kata_worker.handlers import quiz as quiz_handler
from kata_worker.providers.base import ProviderError
from kata_worker.providers.router import Router

PROMPT = "Write quiz questions. <<<SOURCE>>>\nJSON is a text format.\n<<<END>>>\n"
PAYLOAD = json.dumps({"source_id": 4, "text": "JSON is a text format.", "prompt": PROMPT})
SOURCE = (
    "Photosynthesis converts light energy into chemical energy stored in glucose. "
    "Chlorophyll absorbs mostly red and blue light."
)
GOOD_ONE = {
    "question": "Which pigment absorbs most light for photosynthesis?",
    "choices": ["Carotene", "Chlorophyll", "Glucose"],
    "answer_index": 1,
    "quote": "Chlorophyll absorbs mostly red and blue light.",
}
# Has a question, so converting it instead of passing it through changes the bytes.
REPLY = json.dumps({"questions": [GOOD_ONE]})
GOOD_TWO = {
    "question": "How does photosynthesis store energy?",
    "choices": ["As heat", "As sound", "As chemical energy in glucose"],
    "answer_index": 2,
    "quote": "light energy into chemical energy stored in glucose",
}
GOOD_LINES = """\
Q: Which pigment absorbs most light for photosynthesis?
CHOICE: Carotene
RIGHT: Chlorophyll
CHOICE: Glucose
QUOTE: Chlorophyll absorbs mostly red and blue light.
"""
GOOD_TWO_LINES = """\
Q: How does photosynthesis store energy?
CHOICE: As heat
CHOICE: As sound
RIGHT: As chemical energy in glucose
QUOTE: quote: light energy into chemical energy stored in glucose
"""
TWO_RIGHT_LINES = """\
Q: Which is green?
CHOICE: Red
RIGHT: Chlorophyll
RIGHT: Glucose
QUOTE: Chlorophyll absorbs mostly red and blue light.
"""
NO_QUOTE_LINES = """\
Q: How does photosynthesis store energy?
CHOICE: As heat
CHOICE: As sound
RIGHT: As chemical energy in glucose
"""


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


@dataclass
class CoreErrorRouter:
    """A router whose ledger call fails: route raises CoreError."""

    def route(self, task_class: str, system: str, user: str) -> None:
        raise CoreError("ledger down")


def _router(providers: dict[str, FakeProvider]) -> Router:
    return fake_router(providers)


def _job(payload: str = PAYLOAD) -> Job:
    return Job(id=9, payload=payload, kind=quiz_handler.KIND)


def test_registry_discovers_quiz_handler() -> None:
    assert load_handlers()["quiz.generate"] is quiz_handler.handle


def test_success_posts_raw_reply_and_sends_marked_prompt() -> None:
    local = FakeProvider(name="local", script=[REPLY])
    client = FakeClient()

    quiz_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(9, {"raw": REPLY})]
    assert client.failed == []
    assert local.calls == [("", PROMPT)]


def test_model_error_fails_job_and_posts_no_output() -> None:
    local = FakeProvider(name="local", script=[ProviderError("model down")])
    client = FakeClient()

    quiz_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == [9]
    assert client.outputs == []


@pytest.mark.parametrize(
    "payload",
    [
        json.dumps({"source_id": 4, "text": "JSON."}),
        json.dumps({"source_id": 4, "text": "JSON.", "prompt": 7}),
        json.dumps(["prompt"]),
        "not json",
    ],
)
def test_payload_without_prompt_fails_job_and_never_routes(payload: str) -> None:
    local = FakeProvider(name="local", script=[REPLY])
    client = FakeClient()

    quiz_handler.handle(_job(payload), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == [9]
    assert client.outputs == []
    assert local.calls == []


def test_core_error_propagates_and_does_not_fail_job() -> None:
    client = FakeClient()

    with pytest.raises(CoreError):
        quiz_handler.handle(_job(), cast(Router, CoreErrorRouter()), cast(CoreClient, client))

    assert client.failed == []
    assert client.outputs == []


def test_line_reply_posts_quiz_json() -> None:
    local = FakeProvider(name="local", script=[GOOD_LINES + GOOD_TWO_LINES])
    client = FakeClient()

    quiz_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == []
    ((job_id, output),) = client.outputs
    assert job_id == 9
    assert json.loads(output["raw"]) == {"questions": [GOOD_ONE, GOOD_TWO]}


def test_line_reply_with_bad_block_drops_it_and_logs_no_reply_text(
    caplog: pytest.LogCaptureFixture,
) -> None:
    text = GOOD_LINES + TWO_RIGHT_LINES + NO_QUOTE_LINES
    local = FakeProvider(name="local", script=[text])
    client = FakeClient()

    with caplog.at_level(logging.WARNING, logger=quiz_handler.log.name):
        quiz_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    ((_, output),) = client.outputs
    assert json.loads(output["raw"]) == {"questions": [GOOD_ONE]}
    messages = [record.getMessage() for record in caplog.records]
    assert any("dropped 2 of 3" in message for message in messages)
    assert not any("Chlorophyll" in message or "Which is green" in message for message in messages)


def test_golden_line_reply_parses_to_expected_questions() -> None:
    raw = quiz_handler.lines_to_quiz_json(GOOD_LINES + GOOD_TWO_LINES)

    assert parse_questions(raw, SOURCE) == [GOOD_ONE, GOOD_TWO]


def test_golden_partial_line_reply_keeps_only_good_blocks() -> None:
    raw = quiz_handler.lines_to_quiz_json(GOOD_LINES + TWO_RIGHT_LINES + NO_QUOTE_LINES)

    assert parse_questions(raw, SOURCE) == [GOOD_ONE]


def test_golden_garbled_line_reply_has_no_survivor() -> None:
    raw = quiz_handler.lines_to_quiz_json(TWO_RIGHT_LINES + NO_QUOTE_LINES + "RIGHT:\n")

    with pytest.raises(QuizShapeError):
        parse_questions(raw, SOURCE)


PIPE_SOURCE = "Notation uses A | B in tables. Chlorophyll absorbs mostly red and blue light."
PIPE_LINES = """\
Q: Which notation is used | here?
CHOICE: x | y
RIGHT: A | B
CHOICE: C
QUOTE: Notation uses A | B in tables.
"""
PIPE_ONE = {
    "question": "Which notation is used | here?",
    "choices": ["x | y", "A | B", "C"],
    "answer_index": 1,
    "quote": "Notation uses A | B in tables.",
}


def test_golden_pipe_in_question_choice_and_quote_keeps_block() -> None:
    raw = quiz_handler.lines_to_quiz_json(PIPE_LINES)

    assert parse_questions(raw, PIPE_SOURCE) == [PIPE_ONE]


def test_reply_without_question_line_is_posted_unchanged() -> None:
    assert quiz_handler.reply_for_output(REPLY) == REPLY


@pytest.mark.parametrize(
    "block",
    [
        "Q: Two?\nCHOICE: a\nRIGHT: b\nQUOTE: q\n",
        "Q:\nCHOICE: a\nCHOICE: b\nRIGHT: c\nQUOTE: q\n",
        "Q: Five?\nCHOICE: a\nCHOICE: b\nCHOICE: c\nCHOICE: d\nRIGHT: e\nQUOTE: q\n",
        "Q: No right?\nCHOICE: a\nCHOICE: b\nCHOICE: c\nQUOTE: q\n",
        "Q: Empty choice?\nCHOICE:\nCHOICE: a\nCHOICE: b\nRIGHT: c\nQUOTE: q\n",
        "Q: Two quotes?\nCHOICE: a\nCHOICE: b\nRIGHT: c\nQUOTE: q\nQUOTE: r\n",
    ],
    ids=[
        "two-choices",
        "empty-question",
        "five-choices",
        "no-right",
        "empty-choice",
        "second-quote",
    ],
)
def test_block_breaking_a_rule_is_dropped_and_counted(
    block: str, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING, logger=quiz_handler.log.name):
        raw = quiz_handler.lines_to_quiz_json(GOOD_LINES + block)

    assert json.loads(raw) == {"questions": [GOOD_ONE]}
    assert any("dropped 1 of 2" in record.getMessage() for record in caplog.records)


def test_choice_limits_match_core_validation() -> None:
    assert (quiz_handler.MIN_CHOICES, quiz_handler.MAX_CHOICES) == (
        core_questions.MIN_CHOICES,
        core_questions.MAX_CHOICES,
    )
