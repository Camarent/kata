"""The scan.graph handler: one routed request per page, rows and counts as output, failures fail the job."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, cast

import httpx
from fakes.fake_model import CHAT_PATH, FakeModel
from kata_worker.chunk import request_bytes
from kata_worker.config import worker_config
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import load_handlers
from kata_worker.handlers import scan_graph as graph_handler
from kata_worker.handlers.scan_extract import SCAN_CLASS
from kata_worker.providers.base import ProviderError
from kata_worker.providers.router import Router

JOB_ID = 21
PAGE_TEXT = "Pasta is cooked in salted water.\n\nSalt raises the boiling point."
PAYLOAD = json.dumps(
    {"page_key": "p1", "url": "https://example.test/p", "title": "Pasta", "text": PAGE_TEXT}
)
REPLY = "\n".join(
    [
        "TOPIC: Food > Pasta",
        "CONCEPT: Boiling | alias: simmering",
        "POINT: How is pasta cooked? | In salted water. | Cooked in salted water. | core | type: recall",
        "EDGE: Boiling | related | Pasta",
    ]
)


@dataclass
class FakeClient:
    """Records the calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)


class _HttpModelProvider:
    """A text provider that posts one chat completion to the fake model over HTTP, as a local target did."""

    name = "local"
    is_cloud = False
    vision = False
    model_name = "kata-l"

    def __init__(self, base_url: str) -> None:
        self._chat_url = base_url + CHAT_PATH

    def complete(self, system: str, user: str) -> str:
        body = {
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]
        }
        try:
            reply = httpx.post(self._chat_url, json=body, timeout=5.0)
        except httpx.HTTPError as err:
            raise ProviderError(f"fake model unreachable: {err}") from err
        if reply.status_code != 200:
            raise ProviderError(f"fake model answered {reply.status_code}")
        return str(reply.json()["choices"][0]["message"]["content"])


def _router(model: FakeModel) -> Router:
    """A router whose only provider is the local test double, which calls the fake model over HTTP."""
    return Router({SCAN_CLASS: "local"}, {"local": _HttpModelProvider(model.url)}, [].append)


def _job(payload: str = PAYLOAD) -> Job:
    return Job(id=JOB_ID, payload=payload, kind=graph_handler.KIND)


def _cap() -> int:
    return int(worker_config().get("relay", "max_chunk_bytes"))


def _long_page(paragraphs: int) -> str:
    """A page of numbered paragraphs, each near 900 bytes, joined by blank lines."""
    return "\n\n".join(f"paragraph {index} " + "word " * 180 for index in range(paragraphs))


def test_registry_discovers_scan_graph_handler() -> None:
    assert load_handlers()[graph_handler.KIND] is graph_handler.handle


def test_normal_page_sends_one_request_and_posts_rows_and_counts(fake_model: FakeModel) -> None:
    fake_model.add_reply(REPLY)
    client = FakeClient()

    graph_handler.handle(_job(), _router(fake_model), cast(CoreClient, client))

    assert len(fake_model.requests) == 1
    sent = fake_model.requests[0].body["messages"]
    assert sent == [
        {"role": "system", "content": graph_handler.SCAN_GRAPH_PROMPT},
        {"role": "user", "content": PAGE_TEXT},
    ]
    assert client.failed == []
    assert client.outputs == [
        (
            JOB_ID,
            {
                "rows": [
                    {"kind": "topic", "path": ["Food", "Pasta"]},
                    {
                        "kind": "concept",
                        "name": "Boiling",
                        "aliases": ["simmering"],
                        "topic": ["Food", "Pasta"],
                    },
                    {
                        "kind": "point",
                        "concept": "Boiling",
                        "question": "How is pasta cooked?",
                        "answer": "In salted water.",
                        "quote": "Cooked in salted water.",
                        "level": "core",
                        "type": "recall",
                        "claim_source": None,
                        "scope": "private",
                    },
                    {"kind": "edge", "from": "Boiling", "relation": "related", "to": "Pasta"},
                ],
                "bad_lines": 0,
                "prompt_version": graph_handler.PROMPT_VERSION,
                "engine": "local",
            },
        )
    ]


def test_bad_line_is_counted_and_job_still_completes(fake_model: FakeModel) -> None:
    fake_model.add_reply("CONCEPT: Boiling\nPOINT: only one field")
    client = FakeClient()

    graph_handler.handle(_job(), _router(fake_model), cast(CoreClient, client))

    assert client.failed == []
    assert len(client.outputs) == 1
    _, output = client.outputs[0]
    assert output["bad_lines"] == 1
    assert output["rows"] == [{"kind": "concept", "name": "Boiling", "aliases": [], "topic": None}]


def test_page_over_the_cap_is_split_and_rows_keep_order(fake_model: FakeModel) -> None:
    page = _long_page(12)
    assert request_bytes(graph_handler.SCAN_GRAPH_PROMPT, page) > _cap()
    for index in range(1, 5):
        fake_model.add_reply(f"CONCEPT: concept-{index}\nPOINT: only one field")
    client = FakeClient()

    graph_handler.handle(
        _job(json.dumps({"text": page})), _router(fake_model), cast(CoreClient, client)
    )

    parts = [req.body["messages"][1]["content"] for req in fake_model.requests]
    assert len(parts) >= 2
    assert "\n\n".join(parts) == page
    assert all(request_bytes(graph_handler.SCAN_GRAPH_PROMPT, part) <= _cap() for part in parts)
    _, output = client.outputs[0]
    assert [row["name"] for row in output["rows"]] == [
        f"concept-{index}" for index in range(1, len(parts) + 1)
    ]
    assert output["bad_lines"] == len(parts)


def test_model_failure_fails_the_job_and_posts_no_output(fake_model: FakeModel) -> None:
    fake_model.add_reply(500)
    client = FakeClient()

    graph_handler.handle(_job(), _router(fake_model), cast(CoreClient, client))

    assert client.failed == [JOB_ID]
    assert client.outputs == []
