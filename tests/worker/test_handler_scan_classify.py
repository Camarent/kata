"""The scan.classify handler: routed classification, the result as output, failures fail the job."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.chunk import request_bytes
from kata_worker.core_client import CoreClient, CoreError, Job
from kata_worker.handlers import load_handlers
from kata_worker.handlers import scan_classify as scan_handler
from kata_worker.providers.base import ProviderError
from kata_worker.providers.router import Router

PAYLOAD = (
    '{"page_key": "p-12", "text": "TCP is ordered.", '
    '"taxonomy": [{"area": "Networks", "topic": "TCP"}]}'
)
CLASSIFICATION = {
    "area": "Networks",
    "topic": "TCP",
    "candidates": [{"area": "Networks", "topic": "UDP"}],
}
CLASSIFICATION_LINES = "CLASS: Networks | TCP\nCANDIDATE: Networks | UDP"


@dataclass
class FakeClient:
    """Records the calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    usages: list[tuple[int, Any]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        """Record the output without its `usage`, which goes to `usages`."""
        self.usages.append((job_id, obj.get("usage")))
        self.outputs.append((job_id, {key: value for key, value in obj.items() if key != "usage"}))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)


@dataclass
class CoreErrorRouter:
    """A router whose ledger call fails: route raises CoreError."""

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> None:
        raise CoreError("ledger down")


def _job() -> Job:
    return Job(id=11, payload=PAYLOAD, kind=scan_handler.KIND)


def test_registry_discovers_scan_classify_handler() -> None:
    assert load_handlers()[scan_handler.KIND] is scan_handler.handle
    assert scan_handler.KIND == "scan.classify"
    assert scan_handler.SCAN_CLASS == "scan_classify"


def test_output_posts_usage_row_per_call_with_no_reported_tokens() -> None:
    local = FakeProvider(name="local", script=[CLASSIFICATION_LINES])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.usages == [
        (11, [{"model": "", "calls": 1, "input_tokens": 0, "output_tokens": 0}])
    ]


def test_success_posts_classification_as_output_and_sends_scan_prompt() -> None:
    local = FakeProvider(name="local", script=[CLASSIFICATION_LINES])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(11, CLASSIFICATION)]
    assert client.failed == []
    assert local.calls == [(scan_handler.SCAN_SYSTEM_PROMPT, PAYLOAD)]


def test_reply_without_candidates_posts_empty_candidates() -> None:
    local = FakeProvider(name="local", script=["CLASS: Networks | TCP"])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(11, {"area": "Networks", "topic": "TCP", "candidates": []})]


@pytest.mark.parametrize(
    "reply",
    [
        CLASSIFICATION_LINES,
        f"```text\n{CLASSIFICATION_LINES}\n```",
        f"```\n{CLASSIFICATION_LINES}\n```",
    ],
)
def test_fenced_or_plain_reply_posts_classification(reply: str) -> None:
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(11, CLASSIFICATION)]
    assert client.failed == []


@pytest.mark.parametrize(
    "reply",
    [
        "not json",
        "Networks | TCP",
        "CLASS: Networks",
        "CLASS: Networks |",
        "CANDIDATE: Networks | UDP",
        json.dumps({"area": "Networks", "topic": "TCP", "candidates": []}),
    ],
)
def test_reply_without_a_well_formed_class_line_fails_job(reply: str) -> None:
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [11]
    assert client.outputs == []


def test_model_error_fails_job_and_posts_no_output() -> None:
    local = FakeProvider(name="local", script=[ProviderError("model down")])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [11]
    assert client.outputs == []


def test_core_error_from_router_is_reraised_not_failed() -> None:
    client = FakeClient()

    with pytest.raises(CoreError):
        scan_handler.handle(_job(), cast(Router, CoreErrorRouter()), cast(CoreClient, client))

    assert client.failed == []
    assert client.outputs == []


@pytest.fixture(autouse=True)
def example_config(monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    monkeypatch.setattr(scan_handler, "worker_config", lambda: cfg)


def test_page_text_over_the_cap_is_cut_to_its_start(monkeypatch: pytest.MonkeyPatch) -> None:
    cap = 2048
    cfg = load_config(EXAMPLE_PATH, env={})
    capped = Config(
        sections={**cfg.sections, "relay": {**cfg.sections["relay"], "max_chunk_bytes": cap}}
    )
    monkeypatch.setattr(scan_handler, "worker_config", lambda: capped)
    long_text = "z" * 5000
    payload = json.dumps({"page_key": "p-13", "text": long_text, "taxonomy": []})
    local = FakeProvider(name="local", script=[CLASSIFICATION_LINES])
    client = FakeClient()

    scan_handler.handle(
        Job(id=11, payload=payload, kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert len(local.calls) == 1
    system, user = local.calls[0]
    assert request_bytes(system, user) <= cap
    sent = json.loads(user)["text"]
    assert 0 < len(sent) < len(long_text)
    assert long_text.startswith(sent)
    assert client.outputs == [(11, CLASSIFICATION)]


def _chunk_payload(count: int) -> str:
    chunks = [{"id": index, "head": f"chunk {index} " + "h" * 60} for index in range(count)]
    return json.dumps(
        {
            "page_key": "p-14",
            "text": "the full page text is not sent",
            "chunks": chunks,
            "taxonomy": [{"area": "Networks", "topic": "TCP"}],
        }
    )


def _chunk_reply(picks_line: str | None) -> str:
    lines = [CLASSIFICATION_LINES]
    if picks_line is not None:
        lines.append(f"PICKS: {picks_line}")
    return "\n".join(lines)


def test_chunk_reply_posts_the_model_picks_and_sends_heads_only() -> None:
    local = FakeProvider(name="local", script=[_chunk_reply("0, 2")])
    client = FakeClient()

    scan_handler.handle(
        Job(id=11, payload=_chunk_payload(3), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    system, user = local.calls[0]
    assert system == scan_handler.SCAN_CHUNKS_SYSTEM_PROMPT
    sent = json.loads(user)
    assert "text" not in sent
    assert [chunk["id"] for chunk in sent["chunks"]] == [0, 1, 2]
    assert client.outputs == [(11, {**CLASSIFICATION, "picks": [0, 2], "unseen": []})]


def test_unknown_pick_ids_are_dropped() -> None:
    local = FakeProvider(name="local", script=[_chunk_reply("1, 7, x, 99")])
    client = FakeClient()

    scan_handler.handle(
        Job(id=11, payload=_chunk_payload(3), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert client.outputs == [(11, {**CLASSIFICATION, "picks": [1], "unseen": []})]


@pytest.mark.parametrize(
    "picks_line",
    [None, "all", "", "7, 8", "true"],
    ids=["absent", "text", "empty", "unknown", "bool"],
)
def test_missing_or_unusable_picks_default_to_every_chunk(picks_line: str | None) -> None:
    local = FakeProvider(name="local", script=[_chunk_reply(picks_line)])
    client = FakeClient()

    scan_handler.handle(
        Job(id=11, payload=_chunk_payload(3), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert client.outputs == [(11, {**CLASSIFICATION, "picks": [0, 1, 2], "unseen": []})]


def test_repeated_pick_ids_are_posted_once() -> None:
    local = FakeProvider(name="local", script=[_chunk_reply("0, 0, 1, 0")])
    client = FakeClient()

    scan_handler.handle(
        Job(id=11, payload=_chunk_payload(3), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert client.outputs == [(11, {**CLASSIFICATION, "picks": [0, 1], "unseen": []})]


def test_two_hundred_chunk_page_request_stays_under_the_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cap = 6144
    cfg = load_config(EXAMPLE_PATH, env={})
    capped = Config(
        sections={**cfg.sections, "relay": {**cfg.sections["relay"], "max_chunk_bytes": cap}}
    )
    monkeypatch.setattr(scan_handler, "worker_config", lambda: capped)
    local = FakeProvider(name="local", script=[_chunk_reply("0")])
    client = FakeClient()

    scan_handler.handle(
        Job(id=11, payload=_chunk_payload(200), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    system, user = local.calls[0]
    assert request_bytes(system, user) <= cap
    assert client.failed == []
    assert client.outputs[0][1]["picks"] == [0]


def test_chunks_the_classifier_never_saw_are_reported_unseen(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cap = 6144
    cfg = load_config(EXAMPLE_PATH, env={})
    capped = Config(
        sections={**cfg.sections, "relay": {**cfg.sections["relay"], "max_chunk_bytes": cap}}
    )
    monkeypatch.setattr(scan_handler, "worker_config", lambda: capped)
    local = FakeProvider(name="local", script=[_chunk_reply("0")])
    client = FakeClient()

    scan_handler.handle(
        Job(id=11, payload=_chunk_payload(200), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    _system, user = local.calls[0]
    sent_ids = [chunk["id"] for chunk in json.loads(user)["chunks"]]
    assert 0 < len(sent_ids) < 200
    assert client.outputs[0][1]["unseen"] == list(range(len(sent_ids), 200))


def test_unseen_is_empty_when_every_chunk_fits() -> None:
    local = FakeProvider(name="local", script=[_chunk_reply("0, 2")])
    client = FakeClient()

    scan_handler.handle(
        Job(id=11, payload=_chunk_payload(3), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert client.outputs == [(11, {**CLASSIFICATION, "picks": [0, 2], "unseen": []})]


@pytest.mark.parametrize(
    ("reply", "golden"),
    [
        pytest.param(
            "CLASS: Networks | TCP\nCANDIDATE: Networks | UDP\nCANDIDATE: Transport | QUIC",
            '{"area": "Networks", "topic": "TCP", "candidates": '
            '[{"area": "Networks", "topic": "UDP"}, {"area": "Transport", "topic": "QUIC"}]}',
            id="good",
        ),
        pytest.param(
            "CLASS: Networks | TCP\nCANDIDATE: Networks",
            '{"area": "Networks", "topic": "TCP", "candidates": []}',
            id="partial-bad-candidate-dropped",
        ),
        pytest.param(
            "CLASS: Networks | TCP\nCLASS: Transport | QUIC",
            '{"area": "Networks", "topic": "TCP", "candidates": []}',
            id="two-class-lines-first-wins",
        ),
    ],
)
def test_scan_reply_lines_serialise_to_the_golden_output(reply: str, golden: str) -> None:
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert json.dumps(client.outputs[0][1]) == golden
    assert client.failed == []


def test_bad_candidate_lines_are_counted_in_one_log_line(caplog: pytest.LogCaptureFixture) -> None:
    local = FakeProvider(name="local", script=["CLASS: Networks | TCP\nCANDIDATE: a\nCANDIDATE: b"])
    client = FakeClient()

    with caplog.at_level("WARNING", logger=scan_handler.log.name):
        scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    warnings = [record.getMessage() for record in caplog.records if record.levelname == "WARNING"]
    assert warnings == ["dropped 2 malformed CANDIDATE line(s) from a scan.classify reply"]


@pytest.mark.parametrize(
    ("picks_line", "golden"),
    [
        pytest.param(
            "2, 0",
            '{"area": "Networks", "topic": "TCP", "candidates": [{"area": "Networks", '
            '"topic": "UDP"}], "picks": [2, 0], "unseen": []}',
            id="good",
        ),
        pytest.param(
            None,
            '{"area": "Networks", "topic": "TCP", "candidates": [{"area": "Networks", '
            '"topic": "UDP"}], "picks": [0, 1, 2], "unseen": []}',
            id="partial-picks-absent",
        ),
    ],
)
def test_chunk_reply_lines_serialise_to_the_golden_output(
    picks_line: str | None, golden: str
) -> None:
    local = FakeProvider(name="local", script=[_chunk_reply(picks_line)])
    client = FakeClient()

    scan_handler.handle(
        Job(id=11, payload=_chunk_payload(3), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert json.dumps(client.outputs[0][1]) == golden
