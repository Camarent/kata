"""The scan call log: one `scan part` line per scan job with its model calls and bytes; no page or reply text."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_worker.chunk import request_bytes
from kata_worker.core_client import CoreClient, CoreError, Job
from kata_worker.handlers import scan_extract as extract_handler
from kata_worker.handlers import scan_graph as graph_handler
from kata_worker.providers.base import ProviderError
from kata_worker.providers.router import Routed, Router
from kata_worker.scan_call_log import CallLog, part_of

PAGE_TEXT = "Pasta is cooked in salted water.\n\nSalt raises the boiling point."
GRAPH_REPLY = "\n".join(
    [
        "TOPIC: Food > Pasta",
        "CONCEPT: Boiling",
        "POINT: How is pasta cooked? | In salted water. | Cooked in salted water. | core | type: recall",
    ]
)
EXTRACT_REPLY = "BLOCK: 7\nCONCEPT: Ring | Ring | A closed loop of nodes."
EXTRACT_PAYLOAD = json.dumps(
    {
        "area": "Networks",
        "topic": "Topologies",
        "blocks": [{"id": 7, "text": "PRIVATE PAGE TEXT about rings."}],
        "known": [],
    }
)
SCAN_PREFIX = "scan part"


@dataclass
class FakeClient:
    """Records the output and fail calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)


@dataclass
class RaisingRouter:
    """A router whose every call raises the given error."""

    error: Exception

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        raise self.error


def _scan_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [record.getMessage() for record in caplog.records if record.getMessage().startswith(SCAN_PREFIX)]


def _extract_job(payload: str = EXTRACT_PAYLOAD) -> Job:
    return Job(id=31, payload=payload, kind=extract_handler.KIND)


def _graph_job() -> Job:
    payload = json.dumps({"page_key": "p1", "url": "https://example.test/p", "title": "P", "text": PAGE_TEXT})
    return Job(id=32, payload=payload, kind=graph_handler.KIND)


def test_extract_job_logs_one_scan_line(caplog: pytest.LogCaptureFixture) -> None:
    local = FakeProvider(name="local", script=[EXTRACT_REPLY])
    caplog.set_level(logging.INFO)

    extract_handler.handle(_extract_job(), fake_router({"local": local}), cast(CoreClient, FakeClient()))

    assert _scan_lines(caplog) == [
        f"scan part kind=scan.extract job=31 part=7 calls=1 "
        f"request_bytes={request_bytes(extract_handler.SCAN_SYSTEM_PROMPT, EXTRACT_PAYLOAD)} "
        f"reply_bytes={len(EXTRACT_REPLY.encode())}"
    ]


def test_graph_job_logs_one_scan_line(caplog: pytest.LogCaptureFixture) -> None:
    local = FakeProvider(name="local", script=[GRAPH_REPLY])
    caplog.set_level(logging.INFO)

    graph_handler.handle(_graph_job(), fake_router({"local": local}), cast(CoreClient, FakeClient()))

    lines = _scan_lines(caplog)
    assert len(lines) == 1
    assert lines[0].startswith("scan part kind=scan.graph job=32 part=0 calls=1 ")


def test_failed_job_still_logs_one_scan_line(caplog: pytest.LogCaptureFixture) -> None:
    local = FakeProvider(name="local", script=[ProviderError("model down")])
    client = FakeClient()
    caplog.set_level(logging.INFO)

    extract_handler.handle(_extract_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [31]
    lines = _scan_lines(caplog)
    assert len(lines) == 1
    assert lines[0].startswith("scan part kind=scan.extract job=31 part=7 calls=1 ")


def test_core_error_logs_one_scan_line_and_propagates(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)

    with pytest.raises(CoreError):
        extract_handler.handle(
            _extract_job(),
            cast(Router, RaisingRouter(CoreError("ledger down"))),
            cast(CoreClient, FakeClient()),
        )

    lines = _scan_lines(caplog)
    assert len(lines) == 1
    assert lines[0].startswith("scan part kind=scan.extract job=31 part=7 calls=1 ")


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        pytest.param('{"part": {"index": 3}, "blocks": [{"id": 9}]}', 3, id="part-index-wins"),
        pytest.param('{"blocks": [{"id": 9, "text": "x"}]}', 9, id="first-block-id"),
        pytest.param('{"blocks": []}', 0, id="no-blocks"),
        pytest.param('{"part": {"index": true}}', 0, id="bool-index-is-not-a-part"),
        pytest.param("not json at all", 0, id="not-json"),
        pytest.param("[1, 2]", 0, id="json-but-not-an-object"),
    ],
)
def test_part_is_index_then_first_block_id_then_zero(payload: str, expected: int) -> None:
    assert part_of(payload) == expected


def test_part_of_bad_payload_never_raises() -> None:
    assert part_of("{") == 0


def test_retry_counts_as_a_second_call(caplog: pytest.LogCaptureFixture) -> None:
    local = FakeProvider(name="local", script=["no tagged lines here", EXTRACT_REPLY])
    caplog.set_level(logging.INFO)
    client = FakeClient()

    extract_handler.handle(_extract_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == []
    lines = _scan_lines(caplog)
    assert len(lines) == 1
    assert " calls=2 " in lines[0]
    assert f" reply_bytes={len('no tagged lines here'.encode()) + len(EXTRACT_REPLY.encode())}" in lines[0]


def test_call_that_raises_is_still_counted() -> None:
    counts = CallLog(RaisingRouter(ProviderError("model down")))

    with pytest.raises(ProviderError):
        counts.route("scan_extract", "system", "user")

    assert counts.calls == 1
    assert counts.request_bytes == request_bytes("system", "user")
    assert counts.reply_bytes == 0


def test_log_line_holds_no_page_or_reply_text(caplog: pytest.LogCaptureFixture) -> None:
    local = FakeProvider(name="local", script=[EXTRACT_REPLY])
    caplog.set_level(logging.INFO)

    extract_handler.handle(_extract_job(), fake_router({"local": local}), cast(CoreClient, FakeClient()))

    lines = _scan_lines(caplog)
    assert len(lines) == 1
    assert "PRIVATE PAGE TEXT" not in lines[0]
    assert "closed loop" not in lines[0]
    assert "CONCEPT" not in lines[0]
