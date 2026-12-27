"""Relay failure reasons reach RouteExhausted with their own code; a bad local reply moves to the cloud once."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import get_args

import pytest
from kata_core.config import Config
from kata_core.jobs.failure import ProviderReason
from kata_worker.config import worker_config
from kata_worker.core_client import RelayCallState
from kata_worker.model_retry import ask_lines
from kata_worker.providers.client import LOCAL_REASON_FAILURES, ClientProvider
from kata_worker.providers.router import Routed, RouteExhausted, Router
from kata_worker.user_context import current_job_user

EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
ATTEMPTS_ENV = "KATA_WORKER_MODEL_ATTEMPTS"
EXPLAIN = "explain"
SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."
JOB_ID = 42
JOB_USER = 7
GARBAGE = "no tag here"
VALID_REPLY = "TAG: pasta"
RELAY_REASONS = ("local_unreachable", "local_timeout", "local_busy", "cloud_error", "all_failed")


class _Clock:
    """Clock and sleep in one: sleep advances the clock, so a poll loop never waits for real."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


class _FailingCore:
    """Relay core that reports the call present and fails every queued call with one reason."""

    def __init__(self, reason: str) -> None:
        self._reason = reason

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int:
        return JOB_ID

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState:
        return RelayCallState(state="failed", reason=self._reason)

    def relay_presence(self, user_id: int, kind: str) -> bool:
        return True

    def relay_presence_checked(self, user_id: int, kind: str) -> bool:
        return True


class _ScriptedRouter:
    """Fake router: each call answers with the next scripted (reply, engine) and records skip_local."""

    def __init__(self, answers: list[tuple[str, str]]) -> None:
        self._answers = list(answers)
        self.skip_local_flags: list[bool] = []

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        self.skip_local_flags.append(skip_local)
        reply, engine = self._answers.pop(0)
        return Routed(reply=reply, engine=engine)


class _NamedProvider:
    """Provider fake: answers a fixed reply and counts its calls."""

    def __init__(self, name: str, is_cloud: bool) -> None:
        self.name = name
        self.is_cloud = is_cloud
        self.calls = 0

    def complete(self, system: str, user: str, temperature: float | None = None) -> str:
        self.calls += 1
        return f"from {self.name}"


def _parse_tag_line(text: str) -> str:
    if not text.startswith("TAG:"):
        raise ValueError("reply has no TAG line")
    return text[len("TAG:") :].strip()


@pytest.fixture
def config_example(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("KATA_CONFIG", str(EXAMPLE_CONFIG))
    monkeypatch.delenv(ATTEMPTS_ENV, raising=False)
    worker_config.cache_clear()
    yield
    worker_config.cache_clear()


@pytest.mark.parametrize("reason", RELAY_REASONS)
def test_relay_reason_reaches_route_exhausted_with_same_code(reason: str) -> None:
    clock = _Clock()
    cfg = Config(sections={"relay": {"timeout_seconds": 2.0, "max_tokens": 64}})
    local = ClientProvider(cfg, _FailingCore(reason), "local", clock=clock, sleep=clock.sleep)
    router = Router({EXPLAIN: "local"}, {"local": local}, log=lambda line: None)

    with current_job_user(JOB_USER), pytest.raises(RouteExhausted) as info:
        router.route(EXPLAIN, SYSTEM, USER)

    assert info.value.code == reason


@pytest.mark.parametrize("reason", get_args(ProviderReason))
def test_provider_reason_is_the_outcome_of_the_attempt(reason: str) -> None:
    clock = _Clock()
    cfg = Config(sections={"relay": {"timeout_seconds": 2.0, "max_tokens": 64}})
    local = ClientProvider(cfg, _FailingCore(reason), "local", clock=clock, sleep=clock.sleep)
    router = Router({EXPLAIN: "local"}, {"local": local}, log=lambda line: None)

    with current_job_user(JOB_USER), pytest.raises(RouteExhausted) as info:
        router.route(EXPLAIN, SYSTEM, USER)

    # A cloud-named reason is worded for the local target: its attempt carries the local code.
    expected = LOCAL_REASON_FAILURES[reason][1] if reason in LOCAL_REASON_FAILURES else reason
    assert info.value.attempts[0].outcome == expected


def test_garbage_local_reply_sends_next_attempt_to_cloud(config_example: None) -> None:
    router = _ScriptedRouter([(GARBAGE, "local"), (VALID_REPLY, "cloud")])

    result = ask_lines(router, EXPLAIN, SYSTEM, "payload", _parse_tag_line)

    assert result.value == "pasta"
    assert router.skip_local_flags == [False, True]


def test_garbage_cloud_reply_does_not_set_skip_local(config_example: None) -> None:
    router = _ScriptedRouter([(GARBAGE, "cloud"), (VALID_REPLY, "cloud")])

    result = ask_lines(router, EXPLAIN, SYSTEM, "payload", _parse_tag_line)

    assert result.value == "pasta"
    assert router.skip_local_flags == [False, False]


def test_router_skip_local_calls_cloud_provider_only() -> None:
    local = _NamedProvider("local", is_cloud=False)
    cloud = _NamedProvider("cloud", is_cloud=True)
    router = Router({EXPLAIN: "local"}, {"local": local, "cloud": cloud}, log=lambda line: None)

    plain = router.route(EXPLAIN, SYSTEM, USER)
    skipped = router.route(EXPLAIN, SYSTEM, USER, skip_local=True)

    assert (plain.engine, skipped.engine) == ("local", "cloud")
    assert (local.calls, cloud.calls) == (1, 1)
