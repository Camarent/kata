"""Relay provider: answer, timeout, failed call, unreachable core, no job user, chain fall-through."""

from __future__ import annotations

import json

import pytest
from fakes.fake_provider import FakeProvider
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.core_client import CoreError, RelayCallState
from kata_worker.providers.base import ProviderError, ProviderUnreachable
from kata_worker.providers.breaker import CircuitBreaker
from kata_worker.providers.policy import Policy
from kata_worker.providers.relay import (
    FAILED_MESSAGE,
    MODEL_REJECTED_MESSAGE,
    NO_ENGINE_MESSAGE,
    NO_USER_MESSAGE,
    REASONING_ONLY_MESSAGE,
    SECRET_BLOCKED_MESSAGE,
    UNREACHABLE_MESSAGE,
    UNREADABLE_RESULT_MESSAGE,
    RelayProvider,
)
from kata_worker.providers.router import Router
from kata_worker.user_context import current_job_user, current_task_class

SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."
ANSWER = "TCP is a reliable byte stream."
ANSWER_BODY = json.dumps({"v": 2, "engine": "local", "text": ANSWER})
JOB_ID = 42
JOB_USER = 7
TIMEOUT_SECONDS = 2.0
MAX_TOKENS = 4096
TEMPERATURE = 0.2
COOLDOWN_SECONDS = 120.0
JOBS_AFTER_FAILURE = 5
PENDING = RelayCallState(state="pending")


class FakeClock:
    """Clock and sleep in one: sleep advances the clock, so a poll loop ends without real waiting."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


class JumpingClock:
    """Reads 0 for the deadline, then a time past it: the first poll already sees the timeout."""

    def __init__(self) -> None:
        self._reads = 0

    def __call__(self) -> float:
        self._reads += 1
        return 0.0 if self._reads == 1 else TIMEOUT_SECONDS + 1.0


class FakeRelayClient:
    """Records the enqueued calls and returns the scripted states in order; the last one repeats."""

    def __init__(
        self,
        states: list[RelayCallState] | None = None,
        enqueue_error: CoreError | None = None,
        present: bool = True,
    ) -> None:
        self._states = list(states or [PENDING])
        self._enqueue_error = enqueue_error
        self._present = present
        self.enqueued: list[tuple[int, str]] = []
        self.presence_asked: list[int] = []

    def relay_presence(self, user_id: int) -> bool:
        self.presence_asked.append(user_id)
        return self._present

    def enqueue_relay_call(self, user_id: int, request: str) -> int:
        if self._enqueue_error is not None:
            raise self._enqueue_error
        self.enqueued.append((user_id, request))
        return JOB_ID

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState:
        if len(self._states) > 1:
            return self._states.pop(0)
        return self._states[0]


def _config(timeout: float = TIMEOUT_SECONDS) -> Config:
    return Config(sections={"relay": {"timeout_seconds": timeout, "max_tokens": MAX_TOKENS}})


def _provider(
    client: FakeRelayClient, clock: FakeClock, timeout: float = TIMEOUT_SECONDS
) -> RelayProvider:
    return RelayProvider(_config(timeout), client, clock=clock, sleep=clock.sleep)


def test_relay_provider_identity_is_cloud_free_and_text_only() -> None:
    provider = _provider(FakeRelayClient(), FakeClock())

    assert provider.name == "relay"
    assert provider.is_cloud is False
    assert provider.vision is False


def test_answer_returned_for_the_job_user_after_waiting() -> None:
    client = FakeRelayClient([PENDING, PENDING, RelayCallState(state="done", answer=ANSWER_BODY)])
    provider = _provider(client, FakeClock())

    with current_job_user(JOB_USER):
        reply = provider.complete(SYSTEM, USER)

    assert reply == ANSWER
    assert [user_id for user_id, _ in client.enqueued] == [JOB_USER]


def test_queued_request_is_a_neutral_local_request_without_model_and_with_max_tokens() -> None:
    client = FakeRelayClient([RelayCallState(state="done", answer=ANSWER_BODY)])

    with current_job_user(JOB_USER):
        _provider(client, FakeClock()).complete(SYSTEM, USER)

    ((_, request),) = client.enqueued
    assert json.loads(request) == {
        "v": 2,
        "target": "local",
        "task_class": "",
        "system": SYSTEM,
        "user": USER,
        "images": [],
        "temperature": None,
        "max_tokens": MAX_TOKENS,
    }


def test_queued_request_names_the_routed_task_class() -> None:
    client = FakeRelayClient([RelayCallState(state="done", answer=ANSWER_BODY)])

    with current_job_user(JOB_USER), current_task_class("explain"):
        _provider(client, FakeClock()).complete(SYSTEM, USER)

    ((_, request),) = client.enqueued
    assert json.loads(request)["task_class"] == "explain"


def test_queued_request_carries_the_temperature_when_given() -> None:
    client = FakeRelayClient([RelayCallState(state="done", answer=ANSWER_BODY)])

    with current_job_user(JOB_USER):
        _provider(client, FakeClock()).complete(SYSTEM, USER, TEMPERATURE)

    ((_, request),) = client.enqueued
    assert json.loads(request)["temperature"] == TEMPERATURE


def test_empty_result_text_raises_model_error_without_reply_text() -> None:
    body = json.dumps({"v": 2, "engine": "local", "text": ""})
    client = FakeRelayClient([RelayCallState(state="done", answer=body)])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)

    assert str(info.value) == REASONING_ONLY_MESSAGE
    assert info.value.code == "model_error"
    assert USER not in str(info.value)


def test_answer_that_is_not_a_neutral_result_is_a_model_error() -> None:
    body = json.dumps({"choices": [{"message": {"role": "assistant", "content": "the reply"}}]})
    client = FakeRelayClient([RelayCallState(state="done", answer=body)])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)

    assert str(info.value) == UNREADABLE_RESULT_MESSAGE
    assert info.value.code == "model_error"


@pytest.mark.parametrize(
    ("reason", "message", "code"),
    [
        ("no_engine", NO_ENGINE_MESSAGE, "no_engine"),
        ("secret_blocked", SECRET_BLOCKED_MESSAGE, "secret_blocked"),
    ],
    ids=["no_engine", "secret_blocked"],
)
def test_engine_failure_reason_raises_its_own_code(reason: str, message: str, code: str) -> None:
    client = FakeRelayClient([RelayCallState(state="failed", reason=reason)])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)

    assert str(info.value) == message
    assert info.value.code == code


def test_timeout_raises_when_the_add_on_never_answers() -> None:
    clock = FakeClock()
    provider = _provider(FakeRelayClient([PENDING]), clock)

    with current_job_user(JOB_USER), pytest.raises(ProviderError, match="timeout_seconds") as info:
        provider.complete(SYSTEM, USER)

    assert info.value.code == "relay_timeout"
    assert clock.now >= TIMEOUT_SECONDS


def test_clock_past_the_deadline_is_a_relay_timeout_with_no_sleep() -> None:
    sleeps: list[float] = []
    provider = RelayProvider(
        _config(), FakeRelayClient([PENDING]), clock=JumpingClock(), sleep=sleeps.append
    )

    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        provider.complete(SYSTEM, USER)

    assert info.value.code == "relay_timeout"
    assert sleeps == []


def test_clock_past_the_deadline_falls_through_to_next_provider() -> None:
    sleeps: list[float] = []
    relay = RelayProvider(
        _config(), FakeRelayClient([PENDING]), clock=JumpingClock(), sleep=sleeps.append
    )
    base = load_config(EXAMPLE_PATH, env={})
    sections = {**base.sections, "provider_relay": {"task_classes": "explain"}}
    router = Router(
        {"explain": ("relay", "local")},
        {"relay": relay, "local": FakeProvider(name="local", script=["local says"])},
        Policy.from_config(Config(sections=sections), {}),
        lambda _: None,
    )

    with current_job_user(JOB_USER):
        routed = router.route("explain", SYSTEM, USER)

    assert routed.provider == "local"
    assert routed.reply == "local says"
    assert sleeps == []


def test_timeout_is_unreachable_so_the_breaker_counts_it() -> None:
    provider = _provider(FakeRelayClient([PENDING]), FakeClock())

    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable):
        provider.complete(SYSTEM, USER)


def test_failed_call_raises_even_when_an_answer_is_present() -> None:
    client = FakeRelayClient([RelayCallState(state="failed", answer=ANSWER, reason="add_on_error")])
    provider = _provider(client, FakeClock())

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        provider.complete(SYSTEM, USER)

    assert str(info.value) == FAILED_MESSAGE
    assert info.value.code == "model_error"
    assert not isinstance(info.value, ProviderUnreachable)


def test_model_rejected_call_raises_its_own_fixed_message() -> None:
    client = FakeRelayClient([RelayCallState(state="failed", reason="model_rejected")])
    provider = _provider(client, FakeClock())

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        provider.complete(SYSTEM, USER)

    assert str(info.value) == MODEL_REJECTED_MESSAGE
    assert MODEL_REJECTED_MESSAGE != FAILED_MESSAGE
    assert info.value.code == "model_error"


def test_unreachable_core_raises_fixed_message() -> None:
    client = FakeRelayClient(enqueue_error=CoreError("POST /relay/calls -> 503"))
    provider = _provider(client, FakeClock())

    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        provider.complete(SYSTEM, USER)

    assert str(info.value) == UNREACHABLE_MESSAGE
    assert info.value.code == "relay_offline"


def test_no_job_user_raises_and_queues_nothing() -> None:
    client = FakeRelayClient([RelayCallState(state="done", answer=ANSWER_BODY)])
    provider = _provider(client, FakeClock())

    with pytest.raises(ProviderError) as info:
        provider.complete(SYSTEM, USER)

    assert str(info.value) == NO_USER_MESSAGE
    assert info.value.code == "provider_unavailable"
    assert client.enqueued == []


def test_chain_falls_through_to_next_provider_on_relay_failure() -> None:
    base = load_config(EXAMPLE_PATH, env={})
    sections = {**base.sections, "provider_relay": {"task_classes": "explain"}}
    policy = Policy.from_config(Config(sections=sections), {})
    client = FakeRelayClient([RelayCallState(state="failed", reason="add_on_error")])
    router = Router(
        {"explain": ("relay", "local")},
        {
            "relay": _provider(client, FakeClock()),
            "local": FakeProvider(name="local", script=["local says"]),
        },
        policy,
        lambda _: None,
    )

    with current_job_user(JOB_USER):
        routed = router.route("explain", SYSTEM, USER)

    assert routed.reply == "local says"
    assert routed.provider == "local"


def test_chain_falls_through_to_next_provider_on_model_rejected() -> None:
    base = load_config(EXAMPLE_PATH, env={})
    sections = {**base.sections, "provider_relay": {"task_classes": "explain"}}
    policy = Policy.from_config(Config(sections=sections), {})
    client = FakeRelayClient([RelayCallState(state="failed", reason="model_rejected")])
    router = Router(
        {"explain": ("relay", "local")},
        {
            "relay": _provider(client, FakeClock()),
            "local": FakeProvider(name="local", script=["local says"]),
        },
        policy,
        lambda _: None,
    )

    with current_job_user(JOB_USER):
        routed = router.route("explain", SYSTEM, USER)

    assert routed.reply == "local says"
    assert routed.provider == "local"


def _relay_router(
    client: FakeRelayClient,
    clock: FakeClock,
    local: FakeProvider,
    breaker: CircuitBreaker | None = None,
) -> Router:
    base = load_config(EXAMPLE_PATH, env={})
    sections = {**base.sections, "provider_relay": {"task_classes": "explain"}}
    policy = Policy.from_config(Config(sections=sections), {})
    return Router(
        {"explain": ("relay", "local")},
        {"relay": _provider(client, clock), "local": local},
        policy,
        lambda _: None,
        breaker,
    )


def test_is_available_is_false_without_a_job_user() -> None:
    client = FakeRelayClient()
    provider = _provider(client, FakeClock())

    assert provider.is_available() is False
    assert client.presence_asked == []


@pytest.mark.parametrize("present", [True, False], ids=["polling", "not_polling"])
def test_is_available_follows_the_add_on_presence(present: bool) -> None:
    client = FakeRelayClient(present=present)
    provider = _provider(client, FakeClock())

    with current_job_user(JOB_USER):
        available = provider.is_available()

    assert available is present
    assert client.presence_asked == [JOB_USER]


def test_add_on_not_polling_is_skipped_without_enqueue_and_next_provider_answers() -> None:
    client = FakeRelayClient([RelayCallState(state="done", answer=ANSWER_BODY)], present=False)
    router = _relay_router(client, FakeClock(), FakeProvider(name="local", script=["local says"]))

    with current_job_user(JOB_USER):
        routed = router.route("explain", SYSTEM, USER)

    assert routed.provider == "local"
    assert routed.reply == "local says"
    assert client.enqueued == []


def test_polling_add_on_still_gets_the_call() -> None:
    client = FakeRelayClient([RelayCallState(state="done", answer=ANSWER_BODY)], present=True)
    router = _relay_router(client, FakeClock(), FakeProvider(name="local", script=["local says"]))

    with current_job_user(JOB_USER):
        routed = router.route("explain", SYSTEM, USER)

    assert routed.provider == "relay"
    assert routed.reply == ANSWER
    assert len(client.enqueued) == 1


def test_failing_relay_costs_one_wait_per_cooldown_across_jobs() -> None:
    clock = FakeClock()
    client = FakeRelayClient([PENDING], present=True)
    breaker = CircuitBreaker(cooldown_seconds=COOLDOWN_SECONDS, clock=clock)
    local = FakeProvider(name="local", script=["local says"] * (JOBS_AFTER_FAILURE + 2))
    router = _relay_router(client, clock, local, breaker)

    with current_job_user(JOB_USER):
        for _ in range(JOBS_AFTER_FAILURE + 1):
            router.route("explain", SYSTEM, USER)
        assert len(client.enqueued) == 1

        clock.now += COOLDOWN_SECONDS
        router.route("explain", SYSTEM, USER)

    assert len(client.enqueued) == 2
