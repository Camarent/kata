"""The tag handler: a reply missing its closing brace is repaired; two unreadable replies fail with parse_error."""

from __future__ import annotations

from typing import Any, cast

from fakes.fake_provider import FakeProvider, fake_router
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import tag as tag_handler
from kata_worker.providers.base import PARSE_ERROR

GOOD_REPLY = '{"category": "Networking", "topic": "TCP handshake"}'
PAYLOAD = "TCP handshake is the three-step connection setup."


class FakeClient:
    """Records the report and fail calls a tag handler makes."""

    def __init__(self) -> None:
        self.reports: list[tuple[int, str, str]] = []
        self.failures: list[tuple[int, Any, Any]] = []

    def report(self, job_id: int, category: str, topic: str) -> None:
        self.reports.append((job_id, category, topic))

    def fail(self, job_id: int, error: Any = None, detail: Any = None) -> None:
        self.failures.append((job_id, error, detail))


def _job() -> Job:
    return Job(id=7, payload=PAYLOAD, kind=tag_handler.KIND)


def test_reply_missing_closing_brace_is_repaired_and_reported() -> None:
    local = FakeProvider(name="local", script=[GOOD_REPLY[:-1]])
    client = FakeClient()

    tag_handler.handle(_job(), cast(Any, fake_router({"local": local})), cast(CoreClient, client))

    assert client.reports == [(7, "Networking", "TCP handshake")]
    assert client.failures == []


def test_two_unreadable_replies_fail_the_job_with_parse_error() -> None:
    local = FakeProvider(name="local", script=["not json", "still not json"])
    client = FakeClient()

    tag_handler.handle(_job(), cast(Any, fake_router({"local": local})), cast(CoreClient, client))

    assert client.reports == []
    assert [failure[1] for failure in client.failures] == [PARSE_ERROR]
