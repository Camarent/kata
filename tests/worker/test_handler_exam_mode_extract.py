"""The exam_mode_extract page handler: routed page reading posted to its ticket, failures give it back, no page text logged."""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import cast

import pytest
from kata_worker.chunk import request_bytes
from kata_worker.config import worker_config
from kata_worker.core_client import CoreClient, CoreError, ExamAnalysisItem
from kata_worker.handlers import exam_mode_extract as handler
from kata_worker.handlers import load_handlers
from kata_worker.providers.router import Routed, Router

SENTINEL = "SENTINEL-PAGE-9c1d"
ITEM = ExamAnalysisItem(
    ticket=8,
    session_id=2,
    position=0,
    question=f"Page: {SENTINEL} Which protocol is faster?",
    choices=(),
    picked=None,
    kind="page",
)
QUESTIONS = [{"question": "Which protocol is faster?", "choices": ["UDP", "TCP"], "picked": 0}]
REPLY = "Q: Which protocol is faster?\nPICKED: UDP\nCHOICE: TCP"


@dataclass
class FakeRouter:
    reply: str = REPLY
    error: Exception | None = None
    seen: list[tuple[str, str, str]] = field(default_factory=list)

    def route(self, task_class: str, system: str, user: str) -> Routed:
        self.seen.append((task_class, system, user))
        if self.error is not None:
            raise self.error
        return Routed(reply=self.reply, engine="fake")


@dataclass
class FakeClient:
    pages: list[tuple[int, list[dict[str, object]]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)
    renewed: list[int] = field(default_factory=list)

    def report_exam_page(self, ticket: int, questions: list[dict[str, object]]) -> None:
        self.pages.append((ticket, list(questions)))

    def renew_exam_item(self, ticket: int) -> None:
        self.renewed.append(ticket)

    def fail_exam_analysis(self, ticket: int) -> None:
        self.failed.append(ticket)


def _run(router: FakeRouter, client: FakeClient) -> None:
    handler.handle_page(ITEM, cast(Router, router), cast(CoreClient, client))


def test_success_posts_the_questions_to_the_ticket() -> None:
    router = FakeRouter()
    client = FakeClient()

    _run(router, client)

    assert client.pages == [(8, QUESTIONS)]
    assert client.failed == []


def test_page_text_goes_to_the_router_under_the_exam_analyse_class() -> None:
    router = FakeRouter()

    _run(router, FakeClient())

    task_class, _, user = router.seen[0]
    assert task_class == "exam_analyse"
    assert user == ITEM.question


def test_fenced_reply_is_read() -> None:
    client = FakeClient()

    _run(FakeRouter(reply=f"```\n{REPLY}\n```"), client)

    assert client.pages == [(8, QUESTIONS)]


def test_picked_line_gives_its_position_among_the_choices() -> None:
    client = FakeClient()

    _run(FakeRouter(reply="Q: q\nCHOICE: A\nCHOICE: B\nPICKED: C\nCHOICE: D"), client)

    assert client.pages == [(8, [{"question": "q", "choices": ["A", "B", "C", "D"], "picked": 2}])]


def test_question_without_a_picked_line_has_no_pick() -> None:
    client = FakeClient()

    _run(FakeRouter(reply="Q: q\nCHOICE: A\nCHOICE: B"), client)

    assert client.pages == [(8, [{"question": "q", "choices": ["A", "B"], "picked": None}])]


def test_none_reply_posts_no_questions() -> None:
    client = FakeClient()

    _run(FakeRouter(reply="NONE:"), client)

    assert client.pages == [(8, [])]
    assert client.failed == []


def test_malformed_question_is_dropped_and_the_others_kept(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.WARNING)
    client = FakeClient()
    reply = (
        "Q: double pick\nPICKED: A\nPICKED: B\n"
        "Q: empty choice\nCHOICE: A\nCHOICE:\n"
        "Q: good\nCHOICE: A\nPICKED: B"
    )

    _run(FakeRouter(reply=reply), client)

    assert client.pages == [(8, [{"question": "good", "choices": ["A", "B"], "picked": 1}])]
    assert "dropped 2 malformed question(s)" in caplog.text


@pytest.mark.parametrize(
    "reply",
    [
        pytest.param("", id="empty"),
        pytest.param("not json", id="no_q_and_no_none"),
        pytest.param("CHOICE: A\nPICKED: B", id="choices_without_a_question"),
    ],
)
def test_reply_without_a_question_or_none_gives_the_ticket_back(reply: str) -> None:
    client = FakeClient()

    _run(FakeRouter(reply=reply), client)

    assert client.pages == []
    assert client.failed == [8]


def test_router_error_gives_the_ticket_back() -> None:
    client = FakeClient()

    _run(FakeRouter(error=RuntimeError("engine down")), client)

    assert client.failed == [8]


def test_core_error_from_post_gives_the_ticket_back() -> None:
    class ReportFails(FakeClient):
        def report_exam_page(self, ticket: int, questions: list[dict[str, object]]) -> None:
            raise CoreError("POST output -> 500")

    client = ReportFails()

    _run(FakeRouter(), client)

    assert client.failed == [8]


def test_sentinel_page_text_never_reaches_the_log(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)

    _run(FakeRouter(reply=f"Q: {SENTINEL}\nPICKED: A\nPICKED: B"), FakeClient())
    _run(FakeRouter(reply=f"not json {SENTINEL}"), FakeClient())
    _run(FakeRouter(error=RuntimeError(SENTINEL)), FakeClient())
    _run(FakeRouter(), FakeClient())

    assert SENTINEL not in caplog.text
    assert "exam page ticket 8 failed: TypeError" in caplog.text


@dataclass
class PartRouter:
    """Answers the n-th request (1-based) with reply_for(n); the request that is error_at raises."""

    reply_for: Callable[[int], str]
    error_at: int | None = None
    seen: list[str] = field(default_factory=list)

    def route(self, task_class: str, system: str, user: str) -> Routed:
        self.seen.append(user)
        index = len(self.seen)
        if index == self.error_at:
            raise RuntimeError("engine down")
        return Routed(reply=self.reply_for(index), engine="fake")


def _cap() -> int:
    return int(worker_config().get("relay", "max_chunk_bytes"))


def _long_page() -> str:
    """A page of question blocks, each 900 bytes, joined by blank lines: longer than one relay request."""
    return "\n\n".join(f"Q: block {n} " + "word " * 180 for n in range(_cap() // 900 + 2))


def _read(router: PartRouter, client: FakeClient, text: str) -> None:
    item = replace(ITEM, question=text)
    handler.handle_page(item, cast(Router, router), cast(CoreClient, client))


def _question_reply(index: int) -> str:
    return f"Q: part {index}\nCHOICE: A\nCHOICE: B"


def test_long_page_renews_the_ticket_before_each_later_part() -> None:
    router = PartRouter(reply_for=_question_reply)
    client = FakeClient()

    _read(router, client, _long_page())

    assert client.renewed == [ITEM.ticket] * (len(router.seen) - 1)


def test_short_page_does_not_renew_the_ticket() -> None:
    client = FakeClient()

    _read(PartRouter(reply_for=_question_reply), client, "Q: short\nCHOICE: A\nCHOICE: B")

    assert client.renewed == []


def test_long_page_is_read_in_parts_and_posted_once_in_page_order() -> None:
    router = PartRouter(reply_for=_question_reply)
    client = FakeClient()

    _read(router, client, _long_page())

    assert len(router.seen) > 1
    assert client.failed == []
    assert len(client.pages) == 1
    assert [question["question"] for question in client.pages[0][1]] == [
        f"part {index}" for index in range(1, len(router.seen) + 1)
    ]


def test_every_part_request_fits_the_relay_cap_with_the_system_prompt() -> None:
    router = PartRouter(reply_for=_question_reply)

    _read(router, FakeClient(), _long_page())

    assert "".join(router.seen) == _long_page()
    assert all(request_bytes(handler.SYSTEM_PROMPT, part) <= _cap() for part in router.seen)


def test_none_part_adds_no_question_and_does_not_fail_the_page() -> None:
    router = PartRouter(reply_for=lambda index: "NONE" if index == 1 else _question_reply(index))
    client = FakeClient()

    _read(router, client, _long_page())

    assert len(router.seen) > 1
    assert client.failed == []
    assert [question["question"] for question in client.pages[0][1]] == [
        f"part {index}" for index in range(2, len(router.seen) + 1)
    ]


def test_failed_part_gives_the_whole_page_back_and_posts_nothing() -> None:
    client = FakeClient()

    _read(PartRouter(reply_for=_question_reply, error_at=2), client, _long_page())

    assert client.pages == []
    assert client.failed == [8]


def test_malformed_part_reply_gives_the_whole_page_back_and_posts_nothing() -> None:
    client = FakeClient()
    router = PartRouter(
        reply_for=lambda index: "not json" if index == 2 else _question_reply(index)
    )

    _read(router, client, _long_page())

    assert client.pages == []
    assert client.failed == [8]


def test_short_page_makes_exactly_one_call() -> None:
    router = PartRouter(reply_for=_question_reply)

    _read(router, FakeClient(), "Q: short page")

    assert router.seen == ["Q: short page"]


def test_question_block_is_not_cut_in_two_while_it_fits_a_part() -> None:
    blocks = [f"Q: block {n} " + "word " * (_cap() * 2 // 5 // 5) for n in range(5)]
    router = PartRouter(reply_for=_question_reply)

    _read(router, FakeClient(), "\n\n".join(blocks))

    assert len(router.seen) > 1
    assert all(sum(block in part for part in router.seen) == 1 for block in blocks)


def test_page_handler_is_not_a_job_kind() -> None:
    assert "page" not in load_handlers()
