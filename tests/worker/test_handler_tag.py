"""The tag handler: a TAG line is reported; a partial or garbled reply, twice, fails with parse_error."""

from __future__ import annotations

from typing import Any, cast

from fakes.fake_provider import FakeProvider, fake_router
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import tag as tag_handler
from kata_worker.providers.base import PARSE_ERROR

GOOD_REPLY = "TAG: Networking | TCP handshake"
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


def test_tag_line_reply_is_reported_as_category_and_topic() -> None:
    local = FakeProvider(name="local", script=[GOOD_REPLY])
    client = FakeClient()

    tag_handler.handle(_job(), cast(Any, fake_router({"local": local})), cast(CoreClient, client))

    assert client.reports == [(7, "Networking", "TCP handshake")]
    assert client.failures == []


def test_partial_tag_line_twice_fails_the_job_with_parse_error() -> None:
    local = FakeProvider(name="local", script=["TAG: Networking", "TAG: Networking"])
    client = FakeClient()

    tag_handler.handle(_job(), cast(Any, fake_router({"local": local})), cast(CoreClient, client))

    assert client.reports == []
    assert [failure[1] for failure in client.failures] == [PARSE_ERROR]


def test_garbled_replies_twice_fail_the_job_with_parse_error() -> None:
    local = FakeProvider(name="local", script=["not a tag", "still not a tag"])
    client = FakeClient()

    tag_handler.handle(_job(), cast(Any, fake_router({"local": local})), cast(CoreClient, client))

    assert client.reports == []
    assert [failure[1] for failure in client.failures] == [PARSE_ERROR]
