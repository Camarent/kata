"""The exam_mode_extract page handler: routed page reading posted to its ticket, failures give it back, no page text logged."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import cast

import pytest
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
REPLY = json.dumps({"questions": QUESTIONS})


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

    def report_exam_page(self, ticket: int, questions: list[dict[str, object]]) -> None:
        self.pages.append((ticket, list(questions)))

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

    _run(FakeRouter(reply=f"```json\n{REPLY}\n```"), client)

    assert client.pages == [(8, QUESTIONS)]


def test_reply_missing_its_last_closer_is_read() -> None:
    client = FakeClient()

    _run(FakeRouter(reply=REPLY[:-1]), client)

    assert client.pages == [(8, QUESTIONS)]
    assert client.failed == []


@pytest.mark.parametrize(
    "reply",
    [
        pytest.param("not json", id="not_json"),
        pytest.param("[]", id="not_an_object"),
        pytest.param('{"questions": "one"}', id="questions_not_a_list"),
        pytest.param('{"questions": ["one"]}', id="question_not_an_object"),
        pytest.param('{"questions": [{"question": 1, "choices": []}]}', id="question_not_text"),
        pytest.param('{"questions": [{"question": "q", "choices": [1]}]}', id="choice_not_text"),
        pytest.param(
            '{"questions": [{"question": "q", "choices": [], "picked": true}]}', id="picked_bool"
        ),
    ],
)
def test_bad_shape_gives_the_ticket_back(reply: str) -> None:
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

    _run(FakeRouter(reply=f"not json {SENTINEL}"), FakeClient())
    _run(FakeRouter(error=RuntimeError(SENTINEL)), FakeClient())
    _run(
        FakeRouter(
            reply=json.dumps({"questions": [{"question": SENTINEL, "choices": [], "picked": None}]})
        ),
        FakeClient(),
    )
    _run(FakeRouter(), FakeClient())

    assert SENTINEL not in caplog.text
    assert "exam page ticket 8 failed: ReplyJsonError" in caplog.text


def test_page_handler_is_not_a_job_kind() -> None:
    assert "page" not in load_handlers()
