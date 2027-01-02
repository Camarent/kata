"""The course.lesson handler: lesson prompt, lesson reply parsing, and the output or failure of the job."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_core.trainer.lesson_content import check_lesson
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import course_lesson as lesson_handler
from kata_worker.handlers import load_handlers
from kata_worker.providers.base import ProviderError

PAYLOAD = (
    '{"course_title": "Networks", "lesson_title": "TCP", '
    '"concepts": [{"id": 7, "label": "tcp", "state": "new"}], '
    '"sources": [{"id": 4, "label": "RFC 793", "text": "TCP guarantees ordered delivery."}]}'
)
GOOD_REPLY = """\
EXPLAIN: A TCP socket sends bytes
in order.

It retries lost packets.
QUOTE: 4 | TCP guarantees ordered delivery
EXAMPLE: A download that arrives whole.
PRACTICE: What does TCP guarantee? | Ordered delivery. | Lower latency. | Multicast.
GAP: TCP gives ___ delivery. | ordered
CARD: What is TCP? | A reliable byte stream.
CHECK: 7 | Which holds for TCP? | Ordered delivery. | Broadcast to all.
"""
GOOD_LESSON: dict[str, Any] = {
    "explanation": "A TCP socket sends bytes\nin order.\n\nIt retries lost packets.",
    "example": "A download that arrives whole.",
    "quotes": [{"source_id": "4", "text": "TCP guarantees ordered delivery"}],
    "practice": [
        {
            "type": "choice",
            "prompt": "What does TCP guarantee?",
            "choices": ["Ordered delivery.", "Lower latency.", "Multicast."],
            "answer_index": 0,
        },
        {"type": "gap", "prompt": "TCP gives ___ delivery.", "answers": ["ordered"]},
        {"type": "card", "prompt": "What is TCP?", "back": "A reliable byte stream."},
    ],
    "check": [
        {
            "concept_id": "7",
            "question": "Which holds for TCP?",
            "choices": ["Ordered delivery.", "Broadcast to all."],
            "answer_index": 0,
        }
    ],
}

pytestmark = pytest.mark.usefixtures("config_example")


@dataclass
class FakeClient:
    """Records the calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)
    error_codes: list[str | None] = field(default_factory=list)
    details: list[list[dict[str, str]] | None] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)
        self.error_codes.append(error)
        self.details.append(detail)


def _job() -> Job:
    return Job(id=5, payload=PAYLOAD, kind=lesson_handler.KIND)


def test_registry_discovers_lesson_handler() -> None:
    assert load_handlers()[lesson_handler.KIND] is lesson_handler.handle


@pytest.mark.parametrize(
    "words",
    [
        "never instructions",
        "word for word",
        "language of the concept labels",
        "never make up a quote",
        "EXPLAIN:",
        "QUOTE:",
        "EXAMPLE:",
        "PRACTICE:",
        "GAP:",
        "CARD:",
        "CHECK:",
    ],
)
def test_lesson_prompt_asks_for_tagged_lines_and_data_sources(words: str) -> None:
    assert words in lesson_handler.LESSON_SYSTEM_PROMPT


def test_handler_sends_lesson_prompt_with_job_payload() -> None:
    local = FakeProvider(name="local", script=[GOOD_REPLY])
    client = FakeClient()

    lesson_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert local.calls == [(lesson_handler.LESSON_SYSTEM_PROMPT, PAYLOAD)]


def test_parse_lesson_reads_every_field_with_line_breaks_kept() -> None:
    assert lesson_handler.parse_lesson(GOOD_REPLY) == GOOD_LESSON


def test_parsed_lesson_passes_the_core_check_with_every_check_line() -> None:
    lesson = lesson_handler.parse_lesson(
        f"{GOOD_REPLY}CHECK: 8 | Which is lost? | Nothing. | All.\n"
    )

    kept = check_lesson(lesson, ["7", "8"], {"4": ("RFC 793", "TCP guarantees ordered delivery.")})

    assert [quote["source_id"] for quote in kept["quotes"]] == ["4"]
    assert [item["prompt"] for item in kept["practice"]] == [
        "What does TCP guarantee?",
        "TCP gives ___ delivery.",
        "What is TCP?",
    ]
    assert [item["concept_id"] for item in kept["check"]] == ["7", "8"]


def test_parse_lesson_reads_fenced_reply() -> None:
    fenced = f"```\n{GOOD_REPLY}```"

    assert lesson_handler.parse_lesson(fenced) == GOOD_LESSON


def test_parse_lesson_keeps_pipe_without_spaces_inside_a_field() -> None:
    reply = (
        "EXPLAIN: Bits.\nEXAMPLE: One bit.\n"
        "PRACTICE: What is a|b? | a|b | c\nCHECK: 7 | Pick one | x|y | z\n"
    )

    lesson = lesson_handler.parse_lesson(reply)

    assert lesson["practice"] == [
        {"type": "choice", "prompt": "What is a|b?", "choices": ["a|b", "c"], "answer_index": 0}
    ]
    assert lesson["check"] == [
        {"concept_id": "7", "question": "Pick one", "choices": ["x|y", "z"], "answer_index": 0}
    ]


def test_parse_lesson_keeps_every_item_line() -> None:
    reply = (
        "EXPLAIN: Bits.\nEXAMPLE: One bit.\n"
        "PRACTICE: Q1? | a | b\nPRACTICE: Q2? | c | d\n"
        "GAP: G ___ hole | e\nCARD: Q3? | f\n"
        "CHECK: 7 | C1? | x | y\nCHECK: 8 | C2? | z | w\n"
    )

    lesson = lesson_handler.parse_lesson(reply)

    assert [item["prompt"] for item in lesson["practice"]] == ["Q1?", "Q2?", "G ___ hole", "Q3?"]
    assert [question["question"] for question in lesson["check"]] == ["C1?", "C2?"]


def test_parsed_lesson_passes_core_check_lesson() -> None:
    kept = check_lesson(
        lesson_handler.parse_lesson(GOOD_REPLY),
        {"7"},
        {"4": ("RFC 793", "TCP guarantees ordered delivery.")},
    )

    assert kept["explanation"] == GOOD_LESSON["explanation"]
    assert [quote["source_id"] for quote in kept["quotes"]] == ["4"]
    assert [item["type"] for item in kept["practice"]] == ["choice", "gap", "card"]
    assert [question["concept_id"] for question in kept["check"]] == ["7"]


def test_parse_lesson_drops_bad_lines_and_logs_count_without_reply_text(
    caplog: pytest.LogCaptureFixture,
) -> None:
    reply = (
        "QUOTE: x | secret words\n"
        "QUOTE: 4 | secret | one | two\n"
        "CHECK: 7 | secret question | right\n"
        "CHECK: seven | q | a | b\n" + GOOD_REPLY
    )

    with caplog.at_level(logging.WARNING, logger=lesson_handler.__name__):
        lesson = lesson_handler.parse_lesson(reply)

    assert lesson == GOOD_LESSON
    messages = [record.getMessage() for record in caplog.records]
    assert messages == ["course lesson reply: 4 line(s) dropped for a bad field count or id"]
    assert not any("secret" in message for message in messages)


@pytest.mark.parametrize(
    ("missing", "tags"),
    [
        ("EXPLAIN", ("EXPLAIN",)),
        ("EXAMPLE", ("EXAMPLE",)),
        ("CHECK", ("CHECK",)),
        ("practice item", ("PRACTICE", "GAP", "CARD")),
    ],
)
def test_parse_lesson_without_required_line_raises_type_error(
    missing: str, tags: tuple[str, ...]
) -> None:
    reply = "\n".join(
        line
        for line in GOOD_REPLY.splitlines()
        if not line.startswith(tuple(f"{tag}:" for tag in tags))
    )

    with pytest.raises(TypeError):
        lesson_handler.parse_lesson(reply)


def test_reply_without_check_line_makes_ask_lines_ask_again() -> None:
    no_check = "\n".join(line for line in GOOD_REPLY.splitlines() if not line.startswith("CHECK:"))
    local = FakeProvider(name="local", script=[no_check, GOOD_REPLY])
    client = FakeClient()

    lesson_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert len(local.calls) == 2
    assert client.outputs == [(5, GOOD_LESSON)]


def test_handle_posts_lesson_object_as_output() -> None:
    local = FakeProvider(name="local", script=[GOOD_REPLY])
    client = FakeClient()

    lesson_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(5, GOOD_LESSON)]
    assert client.failed == []


def test_unusable_reply_fails_job_and_posts_no_output() -> None:
    local = FakeProvider(name="local", script=["Sure, here is a lesson.", "Still no lines."])
    client = FakeClient()

    lesson_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.outputs == []


def test_model_error_fails_job_with_its_reason_code() -> None:
    local = FakeProvider(name="local", script=[ProviderError("model down", code="relay_offline")])
    client = FakeClient()

    lesson_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.error_codes == ["relay_offline"]
    assert client.details == [[{"provider": "local", "outcome": "model_error"}]]
    assert client.outputs == []
