"""A blank concept name drops only that concept; a reply with no concept line or NONE still fails the job."""

from __future__ import annotations

import json
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.chunk import request_bytes
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import source_read as source_handler
from kata_worker.providers.base import PARSE_ERROR

VALID = {"area": "Networks", "topic": "Transport", "name": "TCP handshake"}
VALID_TWO = {"area": "Networks", "topic": "Transport", "name": "UDP datagrams"}
BLANK = {"area": "Networks", "topic": "Transport", "name": "   "}


class FakeClient:
    """Records the output and failure calls a handler makes on the core client."""

    def __init__(self) -> None:
        self.outputs: list[tuple[int, dict[str, Any]]] = []
        self.failed: list[int] = []
        self.fail_codes: list[str | None] = []

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(self, job_id: int, error: str | None = None, detail: Any = None) -> None:
        self.failed.append(job_id)
        self.fail_codes.append(error)


def _reply(concepts: list[dict[str, str]]) -> str:
    return "\n".join(f"CONCEPT: {c['area']} | {c['topic']} | {c['name']}" for c in concepts)


def _job(body: str) -> Job:
    return Job(id=21, payload=json.dumps({"body": body}), kind=source_handler.KIND)


def _cap_relay_chunks(monkeypatch: pytest.MonkeyPatch, cap: int) -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    relay = {**cfg.sections["relay"], "max_chunk_bytes": cap}
    capped = Config(sections={**cfg.sections, "relay": relay})
    monkeypatch.setattr(source_handler, "worker_config", lambda: capped)


def test_blank_name_concept_is_dropped_and_valid_one_posted() -> None:
    local = FakeProvider(name="local", script=[_reply([VALID, BLANK])])
    client = FakeClient()

    source_handler.handle(
        _job("TCP handshake"), fake_router({"local": local}), cast(CoreClient, client)
    )

    assert client.failed == []
    assert client.outputs == [(21, {"concepts": [VALID]})]


def test_blank_name_in_one_piece_keeps_concepts_of_all_pieces(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = "Alpha Beta"
    cap = (
        request_bytes(source_handler.SOURCE_READ_SYSTEM_PROMPT, source_handler._user_message(body))
        - 1
    )
    _cap_relay_chunks(monkeypatch, cap)
    local = FakeProvider(name="local", script=[_reply([VALID, BLANK]), _reply([VALID_TWO])])
    client = FakeClient()

    source_handler.handle(_job(body), fake_router({"local": local}), cast(CoreClient, client))

    assert len(local.calls) == 2
    assert client.failed == []
    assert client.outputs == [(21, {"concepts": [VALID, VALID_TWO]})]


def test_reply_with_only_blank_name_concepts_fails_job() -> None:
    blank_reply = _reply([BLANK])
    local = FakeProvider(name="local", script=[blank_reply, blank_reply])
    client = FakeClient()

    source_handler.handle(
        _job("TCP handshake"), fake_router({"local": local}), cast(CoreClient, client)
    )

    assert client.failed == [21]
    assert client.fail_codes == [PARSE_ERROR]
    assert client.outputs == []


def test_reply_with_neither_concept_line_nor_none_fails_job() -> None:
    local = FakeProvider(name="local", script=["TCP handshake", "TCP handshake"])
    client = FakeClient()

    source_handler.handle(
        _job("TCP handshake"), fake_router({"local": local}), cast(CoreClient, client)
    )

    assert client.failed == [21]
    assert client.fail_codes == [PARSE_ERROR]
    assert client.outputs == []
