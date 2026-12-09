"""Add-on cloud provider: the user's key answers over the cloud relay kind as a neutral result; usage is advisory."""

from __future__ import annotations

import base64
import json

import pytest
from fakes.fake_token import StaticToken
from kata_core.config import Config
from kata_worker.core_client import CoreClient, CoreError, RelayCallState
from kata_worker.providers.addon_cloud import (
    AUTH_MESSAGE,
    CLOUD_KIND,
    NO_CLOUD_KEY_MESSAGE,
    AddonCloudProvider,
    build_addon_cloud,
)
from kata_worker.providers.base import ProviderError, ProviderUnreachable
from kata_worker.providers.guard import GuardedProvider
from kata_worker.providers.relay import (
    NO_ENGINE_MESSAGE,
    NO_USER_MESSAGE,
    SECRET_BLOCKED_MESSAGE,
    UNREACHABLE_MESSAGE,
    UNREADABLE_RESULT_MESSAGE,
)
from kata_worker.user_context import current_job_user, current_task_class

SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."
MODEL = "claude-haiku-5-5"
JOB_ID = 42
JOB_USER = 7
TIMEOUT_SECONDS = 2.0
REFUSED_CORE_URL = "http://127.0.0.1:1"
REPLY = "TCP is a reliable byte stream."
MAX_TOKENS = 1024
PENDING = RelayCallState(state="pending")


def _body(text: str = REPLY, usage: bool = True) -> str:
    """A neutral result as the add-on posts it: engine cloud, the text, and the usage when reported."""
    body: dict[str, object] = {"v": 2, "engine": "cloud", "text": text}
    if usage:
        body["usage"] = {"input_tokens": 11, "output_tokens": 5, "model": MODEL}
    return json.dumps(body)


class FakeClock:
    """Clock and sleep in one: sleep advances the clock, so a poll loop ends without real waiting."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


class FakeAddonClient:
    """Scripted presence and poll states; records the relay calls it takes."""

    def __init__(
        self,
        states: list[RelayCallState] | None = None,
        present: bool = True,
    ) -> None:
        self._states = list(states or [PENDING])
        self._present = present
        self.enqueued: list[tuple[int, str, str]] = []
        self.presence_asked: list[tuple[int, str]] = []

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int:
        self.enqueued.append((user_id, request, kind))
        return JOB_ID

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState:
        if len(self._states) > 1:
            return self._states.pop(0)
        return self._states[0]

    def relay_presence_checked(self, user_id: int, kind: str) -> bool:
        self.presence_asked.append((user_id, kind))
        return self._present


def _config() -> Config:
    return Config(
        sections={
            "provider_anthropic": {"model_name": MODEL, "max_tokens": MAX_TOKENS},
            "provider_anthropic_addon": {},
            "relay": {"timeout_seconds": TIMEOUT_SECONDS},
        }
    )


def _core_config(core_url: str) -> Config:
    return Config(
        sections={
            "worker": {
                "core_url": core_url,
                "core_hosts": [],
                "request_timeout_seconds": 5,
                "poll_interval_seconds": 1,
            }
        }
    )


def _provider(client: FakeAddonClient, clock: FakeClock) -> AddonCloudProvider:
    return AddonCloudProvider(_config(), client, clock=clock, sleep=clock.sleep)


def _done(answer: str) -> RelayCallState:
    return RelayCallState(state="done", answer=answer)


def test_provider_identity_and_model_come_from_the_anthropic_section() -> None:
    provider = _provider(FakeAddonClient(), FakeClock())
    assert provider.name == "anthropic_addon"
    assert provider.is_cloud is True
    assert provider.model_name == MODEL
    assert provider.vision is False


def test_complete_returns_the_text_of_the_neutral_result() -> None:
    client = FakeAddonClient(states=[_done(_body())])
    with current_job_user(JOB_USER):
        reply = _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert reply == REPLY


def test_call_queues_a_neutral_cloud_request_on_the_cloud_kind_with_no_model() -> None:
    client = FakeAddonClient(states=[_done(_body())])
    with current_job_user(JOB_USER), current_task_class("explain"):
        _provider(client, FakeClock()).complete(SYSTEM, USER, 0.2)
    ((user_id, request, kind),) = client.enqueued
    assert (user_id, kind) == (JOB_USER, CLOUD_KIND)
    assert json.loads(request) == {
        "v": 2,
        "target": "cloud",
        "task_class": "explain",
        "system": SYSTEM,
        "user": USER,
        "images": [],
        "temperature": 0.2,
        "max_tokens": MAX_TOKENS,
    }


def test_absent_cloud_key_raises_no_cloud_key_and_queues_nothing() -> None:
    client = FakeAddonClient(present=False)
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert str(info.value) == NO_CLOUD_KEY_MESSAGE
    assert info.value.code == "no_cloud_key"
    assert client.presence_asked == [(JOB_USER, CLOUD_KIND)]
    assert client.enqueued == []


def test_no_job_user_raises_before_any_call() -> None:
    client = FakeAddonClient()
    with pytest.raises(ProviderError) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert str(info.value) == NO_USER_MESSAGE
    assert client.enqueued == []


def test_failed_call_with_no_key_reason_is_no_cloud_key() -> None:
    client = FakeAddonClient(states=[RelayCallState(state="failed", reason="no_key")])
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert str(info.value) == NO_CLOUD_KEY_MESSAGE
    assert info.value.code == "no_cloud_key"


def test_failed_call_with_auth_reason_names_settings_and_cloud_key() -> None:
    client = FakeAddonClient(states=[RelayCallState(state="failed", reason="auth")])
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert str(info.value) == AUTH_MESSAGE
    assert "Settings, Cloud key" in str(info.value)


@pytest.mark.parametrize(
    ("reason", "message", "code"),
    [
        ("no_engine", NO_ENGINE_MESSAGE, "no_engine"),
        ("secret_blocked", SECRET_BLOCKED_MESSAGE, "secret_blocked"),
    ],
    ids=["no_engine", "secret_blocked"],
)
def test_engine_failure_reason_raises_its_own_code(reason: str, message: str, code: str) -> None:
    client = FakeAddonClient(states=[RelayCallState(state="failed", reason=reason)])
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert str(info.value) == message
    assert info.value.code == code


def test_timeout_raises_relay_timeout() -> None:
    clock = FakeClock()
    client = FakeAddonClient(states=[PENDING])
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, clock).complete(SYSTEM, USER)
    assert info.value.code == "relay_timeout"


def test_answer_that_is_not_a_neutral_result_is_a_model_error() -> None:
    client = FakeAddonClient(states=[_done("not json")])
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert str(info.value) == UNREADABLE_RESULT_MESSAGE
    assert info.value.code == "model_error"


def test_usage_on_the_neutral_result_is_returned_as_the_completion_usage() -> None:
    client = FakeAddonClient(states=[_done(_body())])
    with current_job_user(JOB_USER):
        completion = _provider(client, FakeClock()).complete_with_usage(SYSTEM, USER)
    assert completion.text == REPLY
    assert completion.usage is not None
    assert completion.usage.input_tokens == 11
    assert completion.usage.output_tokens == 5


def test_complete_with_usage_makes_no_usage_call_to_the_core() -> None:
    client = FakeAddonClient(states=[_done(_body())])
    with current_job_user(JOB_USER):
        _provider(client, FakeClock()).complete_with_usage(SYSTEM, USER)
    assert not hasattr(client, "record_addon_usage")
    assert len(client.enqueued) == 1


def test_result_without_usage_returns_the_text_with_no_usage() -> None:
    client = FakeAddonClient(states=[_done(_body(usage=False))])
    with current_job_user(JOB_USER):
        completion = _provider(client, FakeClock()).complete_with_usage(SYSTEM, USER)
    assert completion.text == REPLY
    assert completion.usage is None


class _PresenceRefusedClient(FakeAddonClient):
    def relay_presence_checked(self, user_id: int, kind: str) -> bool:
        raise CoreError("host-detail-that-must-not-leak")


class _EnqueueRefusedClient(FakeAddonClient):
    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int:
        raise CoreError("host-detail-that-must-not-leak")


def test_core_unreachable_at_presence_check_is_relay_offline() -> None:
    client = _PresenceRefusedClient()
    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert str(info.value) == UNREACHABLE_MESSAGE
    assert info.value.code == "relay_offline"
    assert "host-detail-that-must-not-leak" not in str(info.value)


def test_core_outage_on_a_real_client_is_relay_offline_and_queues_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = CoreClient(_core_config(REFUSED_CORE_URL), token_source=StaticToken("t"))
    enqueued: list[str] = []
    monkeypatch.setattr(
        client, "enqueue_relay_call", lambda *_args, **_kwargs: enqueued.append("queued")
    )
    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert info.value.code == "relay_offline"
    assert str(info.value) == UNREACHABLE_MESSAGE
    assert enqueued == []


def test_core_refused_enqueue_is_relay_offline() -> None:
    client = _EnqueueRefusedClient()
    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        _provider(client, FakeClock()).complete(SYSTEM, USER)
    assert str(info.value) == UNREACHABLE_MESSAGE
    assert info.value.code == "relay_offline"


def test_vision_call_queues_the_image_as_a_neutral_image_before_the_text() -> None:
    client = FakeAddonClient(states=[_done(_body())])
    image = b"\x89PNG"
    with current_job_user(JOB_USER):
        _provider(client, FakeClock()).complete_vision(SYSTEM, USER, [("image/png", image)])
    payload = json.loads(client.enqueued[0][1])
    assert payload["target"] == "cloud"
    assert payload["user"] == USER
    assert payload["images"] == [
        {"media_type": "image/png", "data": base64.b64encode(image).decode("ascii")}
    ]


def test_build_returns_none_without_a_client() -> None:
    assert build_addon_cloud(_config(), None, lambda _event: None) is None


def test_build_returns_none_without_the_addon_section() -> None:
    config = Config(sections={"provider_anthropic": {"model_name": MODEL, "max_tokens": 1024}})
    client = FakeAddonClient()
    assert build_addon_cloud(config, client, lambda _event: None) is None


def test_build_wraps_the_provider_in_the_guard() -> None:
    client = FakeAddonClient()
    built = build_addon_cloud(_config(), client, lambda _event: None)
    assert isinstance(built, GuardedProvider)
    assert built.is_cloud is True
    assert built.name == "anthropic_addon"
