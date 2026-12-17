"""run_forever idle order: the job route and the exam lane both poll before the loop waits."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import cast

import pytest
from kata_core.config import Config, load_config
from kata_worker import loop as loop_module
from kata_worker.core_client import CoreError

EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
POLL_SECONDS = 7.0


def _config() -> Config:
    env = {"KATA_WORKER_CORE_URL": "http://127.0.0.1:9", "KATA_WORKER_POLL_INTERVAL_SECONDS": "7"}
    return load_config(path=EXAMPLE_CONFIG, env=env)


class _CloudRouter:
    """A router stub: scan.extract targets a cloud provider, so run_forever starts no pool."""

    def target_of(self, _task_class: str) -> str:
        return "cloud"


class _ScriptedStop:
    """A stop event that records each wait and reports set once `waits_allowed` waits have run."""

    def __init__(self, waits_allowed: int) -> None:
        self._waits_allowed = waits_allowed
        self.events: list[tuple[str, object]] = []

    def is_set(self) -> bool:
        return sum(1 for kind, _ in self.events if kind == "wait") >= self._waits_allowed

    def wait(self, timeout: float) -> bool:
        self.events.append(("wait", timeout))
        return True


def _run(
    monkeypatch: pytest.MonkeyPatch,
    results: list[bool | Exception],
    waits_allowed: int,
) -> _ScriptedStop:
    """Run the real run_forever; each pass returns or raises the next scripted result, then idles."""
    stop = _ScriptedStop(waits_allowed)
    script = list(results)

    def scripted_run_once(
        client: object,
        router: object,
        handlers: object = None,
        poll_lane: bool = False,
    ) -> bool:
        stop.events.append(("pass", poll_lane))
        outcome: bool | Exception = script.pop(0) if script else False
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(loop_module, "CoreClient", lambda _cfg: object())
    monkeypatch.setattr(loop_module, "build_router", lambda _cfg, _client: _CloudRouter())
    monkeypatch.setattr(loop_module, "run_once", scripted_run_once)
    loop_module.run_forever(_config(), cast(threading.Event, stop))
    return stop


def _between_waits(events: list[tuple[str, object]]) -> list[list[tuple[str, object]]]:
    """The pass events that fall between consecutive waits, one list per gap."""
    gaps: list[list[tuple[str, object]]] = [[]]
    for event in events:
        if event[0] == "wait":
            gaps.append([])
        else:
            gaps[-1].append(event)
    return gaps


def test_idle_job_route_runs_the_lane_before_the_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    stop = _run(monkeypatch, results=[False, False, False, False], waits_allowed=2)

    # each gap between waits holds one job-route poll and one lane poll
    gaps = _between_waits(stop.events)
    assert gaps[0] == [("pass", False), ("pass", True)]
    assert gaps[1] == [("pass", False), ("pass", True)]
    assert stop.events[2] == ("wait", POLL_SECONDS)


def test_core_error_still_waits_before_the_next_request(monkeypatch: pytest.MonkeyPatch) -> None:
    stop = _run(monkeypatch, results=[CoreError("core down")], waits_allowed=1)

    assert stop.events[0] == ("pass", False)
    assert stop.events[1] == ("wait", POLL_SECONDS)


def test_handled_job_does_not_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    stop = _run(monkeypatch, results=[True, False, False, False], waits_allowed=1)

    # the handled pass goes straight to the next job-route poll: no wait in between
    assert stop.events[0] == ("pass", False)
    assert stop.events[1] == ("pass", False)
    assert stop.events[2] == ("pass", True)
    assert stop.events[3] == ("wait", POLL_SECONDS)
