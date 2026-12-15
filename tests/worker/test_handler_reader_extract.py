"""The reader.extract handler: document through the spool, page images to vision, failures fail the job, spool emptied."""

from __future__ import annotations

import io
import itertools
import json
import logging
import struct
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import pytest
from fakes.fake_core import FakeCore
from fakes.fake_provider import FakeProvider, fake_router
from fakes.fake_token import StaticToken
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_reader.extract import extract
from kata_reader.limits import Limits
from kata_reader.spool import process_once
from kata_worker.core_client import CoreClient, CoreError, DocumentUnavailable, Job
from kata_worker.handlers import load_handlers
from kata_worker.handlers import reader_extract as handler
from kata_worker.providers.base import PARSE_ERROR, ProviderError
from kata_worker.providers.router import Router
from PIL import Image
from pytest import MonkeyPatch

DOC_ID = "0123456789abcdef0123456789abcdef"
PNG_SIG = b"\x89PNG\r\n\x1a\n"
PAYLOAD = json.dumps({"document_id": 7})
DOC_PNG = "image/png"


@dataclass
class FakeClient:
    """Serves one document and records what the handler posts."""

    document: tuple[str, bytes] = (DOC_PNG, b"")
    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)
    fail_args: list[tuple[str | None, list[dict[str, str]] | None]] = field(default_factory=list)

    def document_file(self) -> tuple[str, bytes]:
        return self.document

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)
        self.fail_args.append((error, detail))


class CoreErrorClient(FakeClient):
    def document_file(self) -> tuple[str, bytes]:
        raise CoreError("core down")


class DocumentUnavailableClient(FakeClient):
    def document_file(self) -> tuple[str, bytes]:
        raise DocumentUnavailable("GET job document -> 404")


def _png(width: int, height: int, pad: int = 0) -> bytes:
    ihdr = b"\x00\x00\x00\x0dIHDR" + struct.pack(">II", width, height) + b"\x08\x06\x00\x00\x00"
    return PNG_SIG + ihdr + b"\x00" * 4 + b"\x00" * pad


def _scan_png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), "white").save(buf, "PNG")
    return buf.getvalue()


def _cfg(spool: Path, **reader: Any) -> Config:
    base = load_config(EXAMPLE_PATH, env={})
    section = {**base.sections["reader"], "spool_dir": str(spool), **reader}
    return Config(sections={**base.sections, "reader": section})


def _router(script: list[str | ProviderError]) -> tuple[Router, FakeProvider]:
    provider = FakeProvider(name="local", script=script, vision=True)
    return fake_router({provider.name: provider}), provider


def _setup(
    monkeypatch: MonkeyPatch, spool: Path, sleep: Any, clock: Any = None, **reader: Any
) -> None:
    cfg = _cfg(spool, **reader)
    monkeypatch.setattr(handler, "worker_config", lambda: cfg)
    monkeypatch.setattr(handler, "NEW_ID", lambda: DOC_ID)
    monkeypatch.setattr(handler, "SLEEP", sleep)
    monkeypatch.setattr(handler, "CLOCK", clock or (lambda: 0.0))


def _publish_sleep(
    spool: Path, result: dict[str, Any], images: dict[str, bytes] | None = None
) -> Any:
    """A fake sleep: the first call stands in for the reader and publishes out/<id>/ whole."""

    def sleep(_seconds: float) -> None:
        out = spool / "out" / DOC_ID
        out.mkdir(parents=True, exist_ok=True)
        for name, data in (images or {}).items():
            (out / name).write_bytes(data)
        (out / "result.json").write_text(json.dumps(result), encoding="utf-8")

    return sleep


def _publish_text_sleep(spool: Path, text: str) -> Any:
    """A fake sleep that publishes out/<id>/result.json with the exact text given."""

    def sleep(_seconds: float) -> None:
        out = spool / "out" / DOC_ID
        out.mkdir(parents=True, exist_ok=True)
        (out / "result.json").write_text(text, encoding="utf-8")

    return sleep


def _reader_sleep(spool: Path) -> Any:
    """A fake sleep that runs the real reader spool loop once, in process."""

    def sleep(_seconds: float) -> None:
        process_once(spool / "in", spool / "out", Limits(), runner=extract)

    return sleep


def _result(
    pages: list[dict[str, Any]], status: str = "ok", error: str | None = None
) -> dict[str, Any]:
    return {"v": 1, "id": DOC_ID, "status": status, "error": error, "pages": pages}


def _page(n: int, text: str = "", image: str | None = None) -> dict[str, Any]:
    return {"n": n, "text": text, "image": image}


def _spool_empty(spool: Path) -> bool:
    return all(not any(path.iterdir()) for path in (spool / "in", spool / "out") if path.exists())


def _run(client: FakeClient, router: Router) -> None:
    handler.handle(Job(id=5, payload=PAYLOAD, kind=handler.KIND), router, cast(CoreClient, client))


def test_registry_discovers_reader_handler() -> None:
    assert load_handlers()["reader.extract"] is handler.handle


def test_scan_page_image_goes_to_vision_as_png(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    spool = tmp_path / "spool"
    _setup(monkeypatch, spool, _reader_sleep(spool))
    router, provider = _router(["Scanned words"])
    client = FakeClient(document=(DOC_PNG, _scan_png()))
    _run(client, router)
    assert client.failed == []
    assert client.outputs == [(5, {"pages": [{"n": 1, "text": "Scanned words"}]})]
    assert len(provider.vision_calls) == 1
    system, _user, images = provider.vision_calls[0]
    assert "untrusted" in system
    assert images[0][0] == "image/png"
    assert images[0][1].startswith(PNG_SIG)
    assert _spool_empty(spool)


def test_text_only_page_makes_no_vision_call(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    spool = tmp_path / "spool"
    result = _result([_page(1, text="Plain text")])
    _setup(monkeypatch, spool, _publish_sleep(spool, result))
    router, provider = _router([])
    client = FakeClient()
    _run(client, router)
    assert provider.vision_calls == []
    assert client.outputs == [(5, {"pages": [{"n": 1, "text": "Plain text"}]})]
    assert _spool_empty(spool)


def test_max_images_cap_skips_extra_images(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    spool = tmp_path / "spool"
    names = ["p0001.png", "p0002.png", "p0003.png"]
    pages = [_page(i + 1, text=f"t{i + 1}", image=name) for i, name in enumerate(names)]
    images = {name: _png(20, 20) for name in names}
    _setup(
        monkeypatch, spool, _publish_sleep(spool, _result(pages), images), max_images_per_document=2
    )
    router, provider = _router(["one", "two"])
    client = FakeClient()
    _run(client, router)
    assert len(provider.vision_calls) == 2
    assert client.outputs == [
        (
            5,
            {
                "pages": [
                    {"n": 1, "text": "t1\none"},
                    {"n": 2, "text": "t2\ntwo"},
                    {"n": 3, "text": "t3"},
                ]
            },
        )
    ]
    assert _spool_empty(spool)


def test_reader_error_status_posts_error_code(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    spool = tmp_path / "spool"
    result = _result([], status="error", error="too_large")
    _setup(monkeypatch, spool, _publish_sleep(spool, result))
    router, _provider = _router([])
    client = FakeClient()
    _run(client, router)
    assert client.outputs == [(5, {"pages": [], "error": "too_large"})]
    assert client.failed == []
    assert _spool_empty(spool)


def test_vision_reply_control_chars_are_stripped(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    spool = tmp_path / "spool"
    result = _result([_page(1, text="", image="p0001.png")])
    _setup(monkeypatch, spool, _publish_sleep(spool, result, {"p0001.png": _png(20, 20)}))
    router, _provider = _router(["a\x00b\x07c\td\n"])
    client = FakeClient()
    _run(client, router)
    assert client.outputs == [(5, {"pages": [{"n": 1, "text": "abc\td\n"}]})]
    assert _spool_empty(spool)


def test_vision_reply_is_capped_to_max_text_chars_per_page(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    spool = tmp_path / "spool"
    result = _result([_page(1, text="", image="p0001.png")])
    _setup(
        monkeypatch,
        spool,
        _publish_sleep(spool, result, {"p0001.png": _png(20, 20)}),
        max_text_chars_per_page=10,
    )
    router, _provider = _router(["x" * 50])
    client = FakeClient()
    _run(client, router)
    assert len(client.outputs) == 1
    _job_id, obj = client.outputs[0]
    assert len(obj["pages"][0]["text"]) == 10


def test_failure_log_names_code_without_document_or_page_text(
    tmp_path: Path, monkeypatch: MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    spool = tmp_path / "spool"
    result = _result([_page(1, text="SECRET-PAGE-TEXT", image="p1.png")])
    _setup(monkeypatch, spool, _publish_sleep(spool, result))
    router, _provider = _router([])
    client = FakeClient(document=(DOC_PNG, b"SECRET-DOC-BYTES"))
    caplog.set_level(logging.WARNING, logger=handler.__name__)
    _run(client, router)
    assert client.failed == [5]
    assert "failed while reading document" in caplog.text
    assert "SECRET" not in caplog.text


def _bad_cases() -> list[tuple[str, dict[str, Any], dict[str, bytes] | None]]:
    png_name = "p0001.png"
    return [
        ("wrong version", {**_result([_page(1)]), "v": 2}, None),
        ("page lacks image key", _result([{"n": 1, "text": "hi"}]), None),
        ("page image not a string", _result([{"n": 1, "text": "", "image": 7}]), None),
        ("pages not a list", {**_result([]), "pages": "many"}, None),
        ("bad image name", _result([_page(1, image="p1.png")]), None),
        ("decoy image path", _result([_page(1, image="p0001.png/../x")]), None),
        (
            "oversize png",
            _result([_page(1, image=png_name)]),
            {png_name: _png(10, 10, pad=2_100_000)},
        ),
        (
            "bomb dimensions",
            _result([_page(1, image=png_name)]),
            {png_name: _png(1_000_000, 1_000_000)},
        ),
        (
            "no png signature",
            _result([_page(1, image=png_name)]),
            {png_name: b"\x00" * 8 + _png(40, 30)[8:]},
        ),
    ]


@pytest.mark.parametrize(
    ("name", "result", "images"), _bad_cases(), ids=[case[0] for case in _bad_cases()]
)
def test_bad_result_fails_job_and_empties_spool(
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    name: str,
    result: dict[str, Any],
    images: dict[str, bytes] | None,
) -> None:
    spool = tmp_path / "spool"
    _setup(monkeypatch, spool, _publish_sleep(spool, result, images))
    router, provider = _router(["never"])
    client = FakeClient()
    _run(client, router)
    assert client.failed == [5]
    assert client.outputs == []
    assert provider.vision_calls == []
    assert _spool_empty(spool)


def test_result_missing_its_last_closer_still_reads(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    spool = tmp_path / "spool"
    result = _result([_page(1, text="hello")])
    _setup(monkeypatch, spool, _publish_text_sleep(spool, json.dumps(result)[:-1]))
    router, _provider = _router([])
    client = FakeClient()
    _run(client, router)
    assert client.failed == []
    assert client.outputs == [(5, {"pages": [{"n": 1, "text": "hello"}]})]
    assert _spool_empty(spool)


def test_fenced_result_still_reads(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    spool = tmp_path / "spool"
    result = _result([_page(1, text="hello")])
    _setup(
        monkeypatch, spool, _publish_text_sleep(spool, "```json\n" + json.dumps(result) + "\n```")
    )
    router, _provider = _router([])
    client = FakeClient()
    _run(client, router)
    assert client.failed == []
    assert client.outputs == [(5, {"pages": [{"n": 1, "text": "hello"}]})]
    assert _spool_empty(spool)


def test_garbage_result_fails_job_with_parse_error(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    spool = tmp_path / "spool"
    _setup(monkeypatch, spool, _publish_text_sleep(spool, '{"status": "ok", oops'))
    router, provider = _router([])
    client = FakeClient()
    _run(client, router)
    assert client.failed == [5]
    assert client.outputs == []
    assert provider.vision_calls == []
    assert _spool_empty(spool)
    error, detail = client.fail_args[0]
    assert error == PARSE_ERROR
    assert detail is not None and len(detail) == 1
    assert detail[0]["provider"] == "worker"
    assert detail[0]["outcome"] == "parse_error"


def test_timeout_fails_job_and_empties_spool(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    spool = tmp_path / "spool"
    ticks = itertools.count(0, 200)
    _setup(monkeypatch, spool, lambda _s: None, clock=lambda: next(ticks), wait_seconds=120)
    router, _provider = _router([])
    client = FakeClient()
    _run(client, router)
    assert client.failed == [5]
    assert client.outputs == []
    assert _spool_empty(spool)


def test_vision_failure_fails_job_and_empties_spool(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    spool = tmp_path / "spool"
    result = _result([_page(1, text="", image="p0001.png")])
    _setup(monkeypatch, spool, _publish_sleep(spool, result, {"p0001.png": _png(20, 20)}))
    router, _provider = _router([ProviderError("model down")])
    client = FakeClient()
    _run(client, router)
    assert client.failed == [5]
    assert client.outputs == []
    assert _spool_empty(spool)


def test_no_vision_model_fails_job_named_and_sends_no_image(
    tmp_path: Path, monkeypatch: MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    spool = tmp_path / "spool"
    result = _result([_page(1, text="", image="p0001.png")])
    _setup(monkeypatch, spool, _publish_sleep(spool, result, {"p0001.png": _png(20, 20)}))
    provider = FakeProvider(name="local", script=[], vision=False)
    router = fake_router({provider.name: provider})
    client = FakeClient()
    with caplog.at_level(logging.WARNING, logger=handler.__name__):
        _run(client, router)
    assert client.failed == [5]
    assert client.outputs == []
    assert provider.vision_calls == []
    assert any(handler.NO_VISION_MESSAGE in record.getMessage() for record in caplog.records)
    # The worker sends no model name: the refusal names the target, not the provider's model.
    assert any(
        f"{handler.NO_VISION_MESSAGE}: local" in record.getMessage() for record in caplog.records
    )
    assert _spool_empty(spool)


def test_core_error_propagates_and_empties_spool(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    spool = tmp_path / "spool"
    _setup(monkeypatch, spool, lambda _s: None)
    router, _provider = _router([])
    client = CoreErrorClient()
    with pytest.raises(CoreError):
        _run(client, router)
    assert client.failed == []
    assert _spool_empty(spool)


def test_unusable_document_fails_job_and_empties_spool(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    spool = tmp_path / "spool"
    _setup(monkeypatch, spool, lambda _s: None)
    router, _provider = _router([])
    client = DocumentUnavailableClient()
    _run(client, router)
    assert client.failed == [5]
    assert client.outputs == []
    assert _spool_empty(spool)


def _real_client(core_url: str, token: str, max_file_bytes: int = 1024) -> CoreClient:
    """A real CoreClient: the document GET and the fail POST go over HTTP to the given core."""
    worker = {
        "core_url": core_url,
        "core_hosts": [],
        "request_timeout_seconds": 5,
        "poll_interval_seconds": 1,
    }
    cfg = Config(sections={"worker": worker, "reader": {"max_file_bytes": max_file_bytes}})
    return CoreClient(cfg, token_source=StaticToken(token))


@pytest.mark.parametrize(
    ("document", "max_file_bytes"),
    [
        pytest.param(None, 1024, id="404"),
        pytest.param((DOC_PNG, b"x" * 11), 10, id="oversize"),
        pytest.param(("", b"%PDF-1.4 body"), 1024, id="no-content-type"),
    ],
)
def test_real_core_unusable_document_fails_job_and_empties_spool(
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    fake_core: FakeCore,
    document: tuple[str, bytes] | None,
    max_file_bytes: int,
) -> None:
    spool = tmp_path / "spool"
    _setup(monkeypatch, spool, lambda _s: None)
    if document is None:
        fake_core.job_documents[5] = 999  # no document 999 on the core: the GET answers 404
    else:
        fake_core.documents[8] = document
        fake_core.job_documents[5] = 8
    router, provider = _router([])
    client = _real_client(fake_core.url, fake_core.token, max_file_bytes)
    with client.serving(5, None):
        handler.handle(Job(id=5, payload=PAYLOAD, kind=handler.KIND), router, client)
    assert [(r.method, r.path) for r in fake_core.requests if r.method == "POST"] == [
        ("POST", "/jobs/5/fail")
    ]
    assert provider.vision_calls == []
    assert _spool_empty(spool)


def test_unreachable_core_during_document_get_is_retried_not_failed(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    spool = tmp_path / "spool"
    _setup(monkeypatch, spool, lambda _s: None)
    router, _provider = _router([])
    client = _real_client("http://127.0.0.1:1", "unused-token")
    with client.serving(5, None), pytest.raises(CoreError, match="unreachable"):
        handler.handle(Job(id=5, payload=PAYLOAD, kind=handler.KIND), router, client)
    assert _spool_empty(spool)
