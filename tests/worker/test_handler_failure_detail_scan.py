"""Scan and reader handlers: a job failed on a reason code also posts the per-provider failure detail."""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import reader_extract
from kata_worker.handlers import scan_classify as classify_handler
from kata_worker.handlers import scan_extract as extract_handler
from kata_worker.providers.base import ProviderError
from kata_worker.providers.policy import Policy
from kata_worker.providers.router import Router

PAYLOAD = json.dumps(
    {
        "area": "networking",
        "topic": "TCP",
        "blocks": [{"id": 1, "text": "SYN-ACK starts the handshake."}],
        "known": ["Three-way handshake"],
    }
)
PROVIDER_UNAVAILABLE = "provider_unavailable"
PROVIDER_FAILURE = [{"provider": "local", "outcome": "model_error"}]
DOC_ID = "0123456789abcdef0123456789abcdef"
PNG_SIG = b"\x89PNG\r\n\x1a\n"


@dataclass
class FailClient:
    """Records each fail call with its error code and detail."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[tuple[int, str | None, list[dict[str, str]] | None]] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append((job_id, error, detail))


@dataclass
class ReaderClient(FailClient):
    """Serves one document and records the fail calls."""

    document: tuple[str, bytes] = ("image/png", b"")

    def document_file(self) -> tuple[str, bytes]:
        return self.document


def _png(width: int, height: int) -> bytes:
    ihdr = b"\x00\x00\x00\x0dIHDR" + struct.pack(">II", width, height) + b"\x08\x06\x00\x00\x00"
    return PNG_SIG + ihdr + b"\x00" * 4


def _failing_provider() -> FakeProvider:
    return FakeProvider(name="local", script=[ProviderError("bad reply")])


def _scan_router(provider: FakeProvider, chain_class: str) -> Router:
    policy = Policy.from_config(load_config(EXAMPLE_PATH, env={}), {})
    return Router({chain_class: ("local",)}, {"local": provider}, policy, [].append)


@pytest.mark.parametrize(
    ("module", "scan_class"),
    [
        pytest.param(classify_handler, classify_handler.SCAN_CLASS, id="scan_classify"),
        pytest.param(extract_handler, extract_handler.SCAN_CLASS, id="scan_extract"),
    ],
)
def test_scan_model_failure_posts_reason_code_and_provider_detail(
    module: Any, scan_class: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(module, "worker_config", lambda: load_config(EXAMPLE_PATH, env={}))
    client = FailClient()
    router = _scan_router(_failing_provider(), scan_class)
    module.handle(Job(id=12, payload=PAYLOAD, kind=module.KIND), router, cast(CoreClient, client))
    assert client.failed == [(12, PROVIDER_UNAVAILABLE, PROVIDER_FAILURE)]


def test_reader_vision_failure_posts_reason_code_and_provider_detail(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    spool = tmp_path / "spool"
    base = load_config(EXAMPLE_PATH, env={})
    reader = {**base.sections["reader"], "spool_dir": str(spool)}
    cfg = Config(sections={**base.sections, "reader": reader})
    result = {
        "v": 1,
        "id": DOC_ID,
        "status": "ok",
        "error": None,
        "pages": [{"n": 1, "text": "", "image": "p0001.png"}],
    }

    def publish_reader_output(_seconds: float) -> None:
        out = spool / "out" / DOC_ID
        out.mkdir(parents=True, exist_ok=True)
        (out / "p0001.png").write_bytes(_png(20, 20))
        (out / "result.json").write_text(json.dumps(result), encoding="utf-8")

    monkeypatch.setattr(reader_extract, "worker_config", lambda: cfg)
    monkeypatch.setattr(reader_extract, "NEW_ID", lambda: DOC_ID)
    monkeypatch.setattr(reader_extract, "SLEEP", publish_reader_output)
    monkeypatch.setattr(reader_extract, "CLOCK", lambda: 0.0)

    # The example config keeps vision cloud-only; this test allows the local model, as test_handler_reader_extract does.
    verdicts = {**base.sections["local_capability"], "vision": "kata-l"}
    policy = Policy.from_config(
        Config(sections={**base.sections, "local_capability": verdicts}), {}
    )
    provider = FakeProvider(name="local", script=[ProviderError("model down")], vision=True)
    router = Router(
        {reader_extract.VISION_CLASS: ("local",)}, {"local": provider}, policy, [].append
    )
    client = ReaderClient()
    reader_extract.handle(
        Job(id=5, payload=json.dumps({"document_id": 7}), kind=reader_extract.KIND),
        router,
        cast(CoreClient, client),
    )
    assert client.failed == [(5, PROVIDER_UNAVAILABLE, PROVIDER_FAILURE)]
