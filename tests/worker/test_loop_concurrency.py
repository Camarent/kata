"""run_forever runs scan.extract jobs on a pool for a local target, one at a time for a cloud target.

The fake model blocks on an event, so the test reads how many calls are in flight without any
sleep or CPU load. Every wait is bounded by WAIT_CEILING_S, so a hung loop fails instead of blocking.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from fakes.fake_core import FakeCore
from fakes.fake_token import StaticToken
from kata_core.config import Config, load_config
from kata_worker import core_client
from kata_worker import loop as loop_module
from kata_worker.handlers.scan_extract import KIND as SCAN_KIND
from kata_worker.handlers.scan_extract import SCAN_CLASS
from kata_worker.loop import run_forever
from kata_worker.providers.client import LOCAL_TARGET
from kata_worker.providers.router import Router

EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
WAIT_CEILING_S = 5.0
# How long a fourth call may take to appear when the cap should hold it back. Bounded wait, not a sleep.
NO_EXTRA_CALL_S = 0.5
CLOUD = "cloud"
JOB_COUNT = 10
BOOM_TOPIC = "boom"
REPLY = json.dumps({"blocks": [{"id": 1, "concepts": []}]})
EXTRACT_CONCURRENCY_KEY = "extract_concurrency"


def _payload(topic: str) -> str:
    return json.dumps(
        {"area": "a", "topic": topic, "blocks": [{"id": 1, "text": "t"}], "known": []}
    )


class _GatedProvider:
    """A text provider that holds each call until `release` is set and counts calls in flight."""

    is_cloud = False
    vision = False
    model_name = "kata-test"

    def __init__(self, name: str) -> None:
        self.name = name
        self.release = threading.Event()
        self.entered = threading.Semaphore(0)
        self.finished = threading.Semaphore(0)
        self.peak = 0
        self._active = 0
        self._lock = threading.Lock()

    def complete(self, system: str, user: str) -> str:
        with self._lock:
            self._active += 1
            self.peak = max(self.peak, self._active)
        try:
            self.entered.release()
            if f'"{BOOM_TOPIC}"' in user:
                raise RuntimeError("handler bug for the boom job")
            self.release.wait(WAIT_CEILING_S)
            return REPLY
        finally:
            with self._lock:
                self._active -= 1
            self.finished.release()


@pytest.fixture
def core_url_token(monkeypatch: pytest.MonkeyPatch, fake_core: FakeCore) -> Iterator[None]:
    monkeypatch.setattr(
        core_client, "worker_token_source", lambda _cfg: StaticToken(fake_core.token)
    )
    yield


def _config(core_url: str, setting: int) -> Config:
    env = {"KATA_WORKER_CORE_URL": core_url, "KATA_WORKER_POLL_INTERVAL_SECONDS": "1"}
    cfg = load_config(path=EXAMPLE_CONFIG, env=env)
    worker = {**cfg.sections["worker"], EXTRACT_CONCURRENCY_KEY: setting}
    return Config(sections={**cfg.sections, "worker": worker})


def _enqueue(fake_core: FakeCore, topics: list[str]) -> None:
    for job_id, topic in enumerate(topics, start=1):
        fake_core.enqueue(
            {"id": job_id, "kind": SCAN_KIND, "payload": _payload(topic), "lease_expires_at": "l"}
        )


def _output_job_ids(fake_core: FakeCore) -> set[int]:
    paths = [urlsplit(r.path).path for r in fake_core.requests if r.method == "POST"]
    return {int(path.split("/")[2]) for path in paths if path.endswith("/output")}


def _start(
    monkeypatch: pytest.MonkeyPatch, cfg: Config, router: Router
) -> tuple[threading.Thread, threading.Event]:
    monkeypatch.setattr(loop_module, "build_router", lambda _cfg, _client: router)
    stop = threading.Event()
    worker = threading.Thread(target=run_forever, args=(cfg, stop), daemon=True)
    worker.start()
    return worker, stop


@pytest.mark.usefixtures("core_url_token")
@pytest.mark.parametrize(
    ("setting", "expected_peak"),
    [
        pytest.param(3, 3, id="setting-3-runs-three-at-once"),
        pytest.param(9, 4, id="setting-9-clamped-to-four"),
    ],
)
def test_local_target_runs_at_most_the_clamped_setting_at_once(
    monkeypatch: pytest.MonkeyPatch,
    fake_core: FakeCore,
    setting: int,
    expected_peak: int,
) -> None:
    topics = [f"t{n}" for n in range(JOB_COUNT)]
    _enqueue(fake_core, topics)
    provider = _GatedProvider(LOCAL_TARGET)
    router = Router({SCAN_CLASS: LOCAL_TARGET}, {LOCAL_TARGET: provider}, [].append)
    worker, stop = _start(monkeypatch, _config(fake_core.url, setting), router)
    try:
        for _ in range(expected_peak):
            assert provider.entered.acquire(timeout=WAIT_CEILING_S)
        assert not provider.entered.acquire(timeout=NO_EXTRA_CALL_S)
        provider.release.set()
        for _ in topics:
            assert provider.finished.acquire(timeout=WAIT_CEILING_S)
    finally:
        provider.release.set()
        stop.set()
        worker.join(timeout=WAIT_CEILING_S)
    assert provider.peak == expected_peak
    assert _output_job_ids(fake_core) == set(range(1, JOB_COUNT + 1))


@pytest.mark.usefixtures("core_url_token")
def test_cloud_target_runs_one_scan_job_at_a_time(
    monkeypatch: pytest.MonkeyPatch, fake_core: FakeCore
) -> None:
    topics = [f"t{n}" for n in range(JOB_COUNT)]
    _enqueue(fake_core, topics)
    provider = _GatedProvider(CLOUD)
    router = Router({SCAN_CLASS: CLOUD}, {CLOUD: provider}, [].append)
    worker, stop = _start(monkeypatch, _config(fake_core.url, 3), router)
    try:
        assert provider.entered.acquire(timeout=WAIT_CEILING_S)
        assert not provider.entered.acquire(timeout=NO_EXTRA_CALL_S)
        provider.release.set()
        for _ in topics:
            assert provider.finished.acquire(timeout=WAIT_CEILING_S)
    finally:
        provider.release.set()
        stop.set()
        worker.join(timeout=WAIT_CEILING_S)
    assert provider.peak == 1
    assert _output_job_ids(fake_core) == set(range(1, JOB_COUNT + 1))


@pytest.mark.usefixtures("core_url_token")
def test_one_job_raising_does_not_stop_the_others(
    monkeypatch: pytest.MonkeyPatch, fake_core: FakeCore
) -> None:
    topics = [f"t{n}" for n in range(JOB_COUNT - 1)] + [BOOM_TOPIC]
    _enqueue(fake_core, topics)
    provider = _GatedProvider(LOCAL_TARGET)
    router = Router({SCAN_CLASS: LOCAL_TARGET}, {LOCAL_TARGET: provider}, [].append)
    worker, stop = _start(monkeypatch, _config(fake_core.url, 3), router)
    try:
        provider.release.set()
        for _ in topics:
            assert provider.finished.acquire(timeout=WAIT_CEILING_S)
        assert worker.is_alive()
    finally:
        provider.release.set()
        stop.set()
        worker.join(timeout=WAIT_CEILING_S)
    assert not worker.is_alive()
    assert _output_job_ids(fake_core) == set(range(1, JOB_COUNT))
