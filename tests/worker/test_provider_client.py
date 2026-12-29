"""Client provider: one class on the local and the cloud target; queued payload, outcomes and errors."""

from __future__ import annotations

import base64
import inspect
import json
from typing import get_args

import pytest
from kata_core.config import Config
from kata_core.jobs.failure import ProviderReason
from kata_worker.core_client import CoreError, RelayCallState, RequestTooLarge
from kata_worker.providers import client as client_module
from kata_worker.providers.base import ProviderError, ProviderUnreachable, TokenUsage
from kata_worker.providers.client import (
    ClientProvider,
    FAILED_MESSAGE,
    LOCAL_MODEL_NOT_FOUND_MESSAGE,
    LOCAL_REFUSED_MESSAGE,
    MODEL_REJECTED_MESSAGE,
    NO_ENGINE_MESSAGE,
    PROVIDER_REASON_FAILURES,
    NO_USER_MESSAGE,
    REASONING_ONLY_MESSAGE,
    SECRET_BLOCKED_MESSAGE,
    TIMEOUT_MESSAGE,
    UNREACHABLE_MESSAGE,
)
from kata_worker.user_context import current_job_user, current_task_class

SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."
ANSWER = "TCP is a reliable byte stream."
JOB_ID = 42
JOB_USER = 7
TIMEOUT_SECONDS = 2.0
MAX_TOKENS = 1024
TEMPERATURE = 0.2
IMAGE = ("image/png", b"\x89PNG")
PENDING = RelayCallState(state="pending")
LOCAL_KIND = "relay.chat"
CLOUD_KIND = "relay.cloud"


def _body(text: str = ANSWER) -> str:
    """A neutral result as the add-on posts it."""
    return json.dumps({"v": 2, "engine": "local", "text": text})


def _done(text: str = ANSWER) -> RelayCallState:
    return RelayCallState(state="done", answer=_body(text))


class FakeClock:
    """Clock and sleep in one: sleep advances the clock, so a poll loop ends without real waiting."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


class FakeCore:
    """Scripted presence and poll states; records every queued call with its kind."""

    def __init__(
        self,
        states: list[RelayCallState] | None = None,
        present: bool = True,
        presence_error: CoreError | None = None,
    ) -> None:
        self._states = list(states or [PENDING])
        self._present = present
        self._presence_error = presence_error
        self.enqueued: list[tuple[int, str, str]] = []
        self.presence_asked: list[tuple[int, str]] = []

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int:
        self.enqueued.append((user_id, request, kind))
        return JOB_ID

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState:
        if len(self._states) > 1:
            return self._states.pop(0)
        return self._states[0]

    def relay_presence(self, user_id: int, kind: str) -> bool:
        self.presence_asked.append((user_id, kind))
        if self._presence_error is not None:
            raise self._presence_error
        return self._present

    def relay_presence_checked(self, user_id: int, kind: str) -> bool:
        return self.relay_presence(user_id, kind)


def _config() -> Config:
    return Config(
        sections={"relay": {"timeout_seconds": TIMEOUT_SECONDS, "max_tokens": MAX_TOKENS}}
    )


def _provider(core: FakeCore, clock: FakeClock, target: str) -> ClientProvider:
    return ClientProvider(_config(), core, target, clock=clock, sleep=clock.sleep)


def _queued(core: FakeCore) -> dict[str, object]:
    ((_, request, _),) = core.enqueued
    return json.loads(request)


@pytest.mark.parametrize(
    ("target", "is_cloud", "vision"),
    [("local", False, False), ("cloud", True, True)],
    ids=["local", "cloud"],
)
def test_identity_is_the_target_with_cloud_and_vision_flags(
    target: str, is_cloud: bool, vision: bool
) -> None:
    provider = _provider(FakeCore(), FakeClock(), target)

    assert provider.name == target
    assert provider.is_cloud is is_cloud
    assert provider.vision is vision


@pytest.mark.parametrize("target", ["local", "cloud"], ids=["local", "cloud"])
def test_queued_request_names_the_target_and_carries_no_model_or_url(target: str) -> None:
    core = FakeCore(states=[_done()])

    with current_job_user(JOB_USER), current_task_class("explain"):
        _provider(core, FakeClock(), target).complete(SYSTEM, USER, TEMPERATURE)

    request = _queued(core)
    assert request == {
        "v": 2,
        "target": target,
        "task_class": "explain",
        "system": SYSTEM,
        "user": USER,
        "images": [],
        "temperature": TEMPERATURE,
        "max_tokens": MAX_TOKENS,
    }
    assert not {"model", "model_name", "url", "provider"} & request.keys()


@pytest.mark.parametrize(
    ("target", "kind"),
    [("local", LOCAL_KIND), ("cloud", CLOUD_KIND)],
    ids=["local", "cloud"],
)
def test_call_is_queued_on_the_relay_kind_of_its_target(target: str, kind: str) -> None:
    core = FakeCore(states=[_done()])

    with current_job_user(JOB_USER):
        _provider(core, FakeClock(), target).complete(SYSTEM, USER)

    ((user_id, _, queued_kind),) = core.enqueued
    assert (user_id, queued_kind) == (JOB_USER, kind)


def test_cloud_vision_call_sends_the_images_base64_encoded() -> None:
    core = FakeCore(states=[_done()])

    with current_job_user(JOB_USER):
        _provider(core, FakeClock(), "cloud").complete_vision(SYSTEM, USER, [IMAGE])

    assert _queued(core)["images"] == [
        {"media_type": "image/png", "data": base64.b64encode(IMAGE[1]).decode("ascii")}
    ]


@pytest.mark.parametrize("target", ["local", "cloud"], ids=["local", "cloud"])
def test_complete_returns_the_text_of_the_neutral_result(target: str) -> None:
    core = FakeCore(states=[PENDING, _done()])

    with current_job_user(JOB_USER):
        reply = _provider(core, FakeClock(), target).complete(SYSTEM, USER)

    assert reply == ANSWER


def test_complete_vision_returns_the_reply_text_in_a_completion() -> None:
    core = FakeCore(states=[_done()])

    with current_job_user(JOB_USER):
        completion = _provider(core, FakeClock(), "cloud").complete_vision(SYSTEM, USER, [IMAGE])

    assert completion.text == ANSWER


def test_complete_vision_passes_the_reported_usage_through() -> None:
    body = json.dumps(
        {
            "v": 2,
            "engine": "cloud",
            "text": ANSWER,
            "usage": {"input_tokens": 11, "output_tokens": 5, "model": "m"},
        }
    )
    core = FakeCore(states=[RelayCallState(state="done", answer=body)])

    with current_job_user(JOB_USER):
        completion = _provider(core, FakeClock(), "cloud").complete_vision(SYSTEM, USER, [IMAGE])

    assert completion.usage is not None
    assert completion.usage.input_tokens == 11
    assert completion.usage.output_tokens == 5


def test_counted_completion_names_the_model() -> None:
    body = json.dumps(
        {
            "v": 2,
            "engine": "cloud",
            "text": ANSWER,
            "usage": {"input_tokens": 11, "output_tokens": 5, "model": "model-a"},
        }
    )
    core = FakeCore(states=[RelayCallState(state="done", answer=body)])

    with current_job_user(JOB_USER):
        completion = _provider(core, FakeClock(), "cloud").complete_counted(SYSTEM, USER)

    assert completion.text == ANSWER
    assert completion.usage == TokenUsage(input_tokens=11, output_tokens=5, model="model-a")


def test_complete_vision_reports_no_usage_when_the_answer_has_none() -> None:
    core = FakeCore(states=[_done()])

    with current_job_user(JOB_USER):
        completion = _provider(core, FakeClock(), "cloud").complete_vision(SYSTEM, USER, [IMAGE])

    assert completion.usage is None


def test_local_call_is_refused_before_queueing_when_no_client_polled() -> None:
    core = FakeCore(present=False)

    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        _provider(core, FakeClock(), "local").complete(SYSTEM, USER)

    assert info.value.code == "relay_offline"
    assert str(info.value) == UNREACHABLE_MESSAGE
    assert core.enqueued == []


def test_cloud_call_is_refused_before_queueing_when_no_key_is_set() -> None:
    core = FakeCore(present=False)

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), "cloud").complete(SYSTEM, USER)

    assert info.value.code == "no_cloud_key"
    assert core.enqueued == []


def test_core_error_on_presence_is_relay_offline_without_queueing() -> None:
    core = FakeCore(presence_error=CoreError("core refused"))

    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        _provider(core, FakeClock(), "local").complete(SYSTEM, USER)

    assert info.value.code == "relay_offline"
    assert core.enqueued == []


@pytest.mark.parametrize("target", ["local", "cloud"], ids=["local", "cloud"])
def test_poll_timeout_raises_relay_timeout(target: str) -> None:
    core = FakeCore(states=[PENDING])

    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        _provider(core, FakeClock(), target).complete(SYSTEM, USER)

    assert info.value.code == "relay_timeout"
    assert str(info.value) == TIMEOUT_MESSAGE


@pytest.mark.parametrize(
    ("target", "reason", "message", "code"),
    [
        ("local", "no_engine", NO_ENGINE_MESSAGE, "no_engine"),
        ("cloud", "no_engine", NO_ENGINE_MESSAGE, "no_engine"),
        ("local", "secret_blocked", SECRET_BLOCKED_MESSAGE, "secret_blocked"),
        ("cloud", "secret_blocked", SECRET_BLOCKED_MESSAGE, "secret_blocked"),
        ("cloud", "no_key", "No cloud key", "no_cloud_key"),
        ("local", "model_rejected", MODEL_REJECTED_MESSAGE, "model_error"),
        ("local", "unknown", FAILED_MESSAGE, "model_error"),
    ],
    ids=[
        "local-no_engine",
        "cloud-no_engine",
        "local-secret_blocked",
        "cloud-secret_blocked",
        "cloud-no_key",
        "local-model_rejected",
        "local-unknown",
    ],
)
def test_failed_call_raises_the_code_of_its_reason(
    target: str, reason: str, message: str, code: str
) -> None:
    core = FakeCore(states=[RelayCallState(state="failed", reason=reason)])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), target).complete(SYSTEM, USER)

    assert info.value.code == code
    assert str(info.value).startswith(message)


def test_secret_blocked_call_carries_rule_and_found_in_to_the_error() -> None:
    state = RelayCallState(
        state="failed", reason="secret_blocked", rule="high_entropy", found_in="user"
    )
    core = FakeCore(states=[state])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), "local").complete(SYSTEM, USER)

    assert info.value.code == "secret_blocked"
    assert info.value.rule == "high_entropy"
    assert info.value.found_in == "user"


@pytest.mark.parametrize("target", ["local", "cloud"], ids=["local", "cloud"])
def test_empty_result_text_raises_model_error_without_reply_text(target: str) -> None:
    core = FakeCore(states=[_done(text="")])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), target).complete(SYSTEM, USER)

    assert str(info.value) == REASONING_ONLY_MESSAGE
    assert info.value.code == "model_error"
    assert USER not in str(info.value)


def test_no_job_user_raises_before_any_call() -> None:
    core = FakeCore(states=[_done()])

    with pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), "local").complete(SYSTEM, USER)

    assert str(info.value) == NO_USER_MESSAGE
    assert core.enqueued == []


def test_client_module_does_not_import_the_deleted_relay_module() -> None:
    source = inspect.getsource(client_module)
    assert "providers.relay" not in source


@pytest.mark.parametrize("reason", get_args(ProviderReason))
def test_provider_reason_is_the_job_code_with_its_fixed_message(reason: str) -> None:
    core = FakeCore(states=[RelayCallState(state="failed", reason=reason)])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), "cloud").complete(SYSTEM, USER)

    assert info.value.code == reason
    assert str(info.value) == PROVIDER_REASON_FAILURES[reason][0]


@pytest.mark.parametrize(
    ("target", "code"),
    [("local", "model_error"), ("cloud", "key_rejected")],
    ids=["local", "cloud"],
)
def test_legacy_auth_reason_is_read_as_key_rejected(target: str, code: str) -> None:
    core = FakeCore(states=[RelayCallState(state="failed", reason="auth")])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), target).complete(SYSTEM, USER)

    assert info.value.code == code


@pytest.mark.parametrize(
    ("reason", "message"),
    [
        ("key_rejected", LOCAL_REFUSED_MESSAGE),
        ("auth", LOCAL_REFUSED_MESSAGE),
        ("model_not_found", LOCAL_MODEL_NOT_FOUND_MESSAGE),
        ("no_credit", FAILED_MESSAGE),
    ],
)
def test_local_cloud_named_reason_gets_local_wording_and_model_error(
    reason: str, message: str
) -> None:
    core = FakeCore(states=[RelayCallState(state="failed", reason=reason)])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), "local").complete(SYSTEM, USER)

    assert info.value.code == "model_error"
    assert str(info.value) == message
    assert "cloud" not in str(info.value).lower()


@pytest.mark.parametrize(
    ("reason", "message"),
    [("model_rejected", MODEL_REJECTED_MESSAGE), ("unknown", FAILED_MESSAGE)],
    ids=["model_rejected", "unknown"],
)
def test_cloud_model_rejected_or_unknown_reason_is_cloud_error(reason: str, message: str) -> None:
    core = FakeCore(states=[RelayCallState(state="failed", reason=reason)])

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), "cloud").complete(SYSTEM, USER)

    assert info.value.code == "cloud_error"
    assert str(info.value).startswith(message)


class _RefusingCore(FakeCore):
    """Core that refuses the queued call as too large (HTTP 413)."""

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int:
        raise RequestTooLarge("POST /relay/calls -> 413")


@pytest.mark.parametrize("target", ["local", "cloud"], ids=["local", "cloud"])
def test_request_too_large_is_too_large_not_relay_offline(target: str) -> None:
    core = _RefusingCore()

    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(core, FakeClock(), target).complete(SYSTEM, USER)

    assert not isinstance(info.value, ProviderUnreachable)
    assert info.value.code == "too_large"
