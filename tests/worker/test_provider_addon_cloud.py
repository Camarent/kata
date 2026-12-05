"""Add-on cloud provider: the user's key answers over the cloud relay kind; usage is advisory."""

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
from kata_worker.providers.base import ProviderError, ProviderUnreachable, TokenUsage
from kata_worker.providers.guard import GuardedProvider
from kata_worker.providers.relay import NO_USER_MESSAGE, UNREACHABLE_MESSAGE
from kata_worker.user_context import current_job_user

SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."
MODEL = "claude-haiku-5-5"
JOB_ID = 42
JOB_USER = 7
TIMEOUT_SECONDS = 2.0
REFUSED_CORE_URL = "http://127.0.0.1:1"
REPLY = "TCP is a reliable byte stream."
PENDING = RelayCallState(state="pending")


def _body(text: str = REPLY, model: str | None = MODEL) -> str:
    body: dict[str, object] = {
        "content": [{"type": "text", "text": text}],
        "stop_reason": "end_turn",
        "usage": {"input_tokens": 11, "output_tokens": 5},
    }
    if model is not None:
        body["model"] = model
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
    """Scripted presence, poll states and usage refusal; records the relay calls it takes."""

    def __init__(
        self,
        states: list[RelayCallState] | None = None,
        present: bool = True,
        usage_error: CoreError | None = None,
    ) -> None:
        self._states = list(states or [PENDING])
        self._present = present
        self._usage_error = usage_error
        self.enqueued: list[tuple[int, str, str]] = []
        self.presence_asked: list[tuple[int, str]] = []
        self.usage: list[tuple[str, TokenUsage]] = []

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

    def record_addon_usage(self, model: str, usage: TokenUsage) -> None:
        if self._usage_error is not None:
            raise self._usage_error
        self.usage.append((model, usage))


def _config() -> Config:
    return Config(
        sections={
            "provider_anthropic": {"model_name": MODEL, "max_tokens": 1024},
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


def _provider(client: FakeAddonClient, clock: FakeClock, log: list[str]) -> AddonCloudProvider:
    return AddonCloudProvider(_config(), client, log.append, clock=clock, sleep=clock.sleep)


def _done(answer: str) -> RelayCallState:
    return RelayCallState(state="done", answer=answer)


def test_provider_identity_and_model_come_from_the_anthropic_section() -> None:
    provider = _provider(FakeAddonClient(), FakeClock(), [])
    assert provider.name == "anthropic_addon"
    assert provider.is_cloud is True
    assert provider.model_name == MODEL
    assert provider.vision is False


def test_complete_returns_the_text_of_the_body_the_add_on_posts() -> None:
    client = FakeAddonClient(states=[_done(_body())])
    with current_job_user(JOB_USER):
        reply = _provider(client, FakeClock(), []).complete(SYSTEM, USER)
    assert reply == REPLY


def test_call_queues_the_messages_request_on_the_cloud_kind() -> None:
    client = FakeAddonClient(states=[_done(_body())])
    with current_job_user(JOB_USER):
        _provider(client, FakeClock(), []).complete(SYSTEM, USER, 0.2)
    ((user_id, request, kind),) = client.enqueued
    assert (user_id, kind) == (JOB_USER, CLOUD_KIND)
    payload = json.loads(request)
    assert payload["model"] == MODEL
    assert payload["system"] == SYSTEM
    assert payload["messages"] == [{"role": "user", "content": USER}]
    assert payload["temperature"] == 0.2


def test_absent_cloud_key_raises_no_cloud_key_and_queues_nothing() -> None:
    client = FakeAddonClient(present=False)
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock(), []).complete(SYSTEM, USER)
    assert str(info.value) == NO_CLOUD_KEY_MESSAGE
    assert info.value.code == "no_cloud_key"
    assert client.presence_asked == [(JOB_USER, CLOUD_KIND)]
    assert client.enqueued == []


def test_no_job_user_raises_before_any_call() -> None:
    client = FakeAddonClient()
    with pytest.raises(ProviderError) as info:
        _provider(client, FakeClock(), []).complete(SYSTEM, USER)
    assert str(info.value) == NO_USER_MESSAGE
    assert client.enqueued == []


def test_failed_call_with_no_key_reason_is_no_cloud_key() -> None:
    client = FakeAddonClient(states=[RelayCallState(state="failed", reason="no_key")])
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock(), []).complete(SYSTEM, USER)
    assert str(info.value) == NO_CLOUD_KEY_MESSAGE
    assert info.value.code == "no_cloud_key"


def test_failed_call_with_auth_reason_names_settings_and_cloud_key() -> None:
    client = FakeAddonClient(states=[RelayCallState(state="failed", reason="auth")])
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock(), []).complete(SYSTEM, USER)
    assert str(info.value) == AUTH_MESSAGE
    assert "Settings, Cloud key" in str(info.value)


def test_timeout_raises_relay_timeout() -> None:
    clock = FakeClock()
    client = FakeAddonClient(states=[PENDING])
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, clock, []).complete(SYSTEM, USER)
    assert info.value.code == "relay_timeout"


def test_answer_that_is_not_a_messages_body_is_a_model_error() -> None:
    client = FakeAddonClient(states=[_done("not json")])
    with current_job_user(JOB_USER), pytest.raises(ProviderError) as info:
        _provider(client, FakeClock(), []).complete(SYSTEM, USER)
    assert info.value.code == "model_error"


def test_usage_is_recorded_under_the_model_the_body_reports() -> None:
    client = FakeAddonClient(states=[_done(_body(model="claude-other"))])
    with current_job_user(JOB_USER):
        completion = _provider(client, FakeClock(), []).complete_with_usage(SYSTEM, USER)
    assert client.usage == [("claude-other", completion.usage)]
    assert completion.usage is not None
    assert completion.usage.input_tokens == 11


def test_usage_falls_back_to_the_configured_model_when_the_body_has_none() -> None:
    client = FakeAddonClient(states=[_done(_body(model=None))])
    with current_job_user(JOB_USER):
        _provider(client, FakeClock(), []).complete(SYSTEM, USER)
    assert [model for model, _usage in client.usage] == [MODEL]


def test_refused_usage_record_is_logged_and_the_reply_is_still_returned() -> None:
    client = FakeAddonClient(
        states=[_done(_body())], usage_error=CoreError("host-detail-that-must-not-log")
    )
    log: list[str] = []
    with current_job_user(JOB_USER):
        reply = _provider(client, FakeClock(), log).complete(SYSTEM, USER)
    assert reply == REPLY
    assert len(log) == 1
    assert "host-detail-that-must-not-log" not in log[0]


def test_body_without_usage_records_nothing_and_returns_the_text() -> None:
    body = json.dumps({"content": [{"type": "text", "text": REPLY}], "model": MODEL})
    client = FakeAddonClient(states=[_done(body)])
    with current_job_user(JOB_USER):
        completion = _provider(client, FakeClock(), []).complete_with_usage(SYSTEM, USER)
    assert completion.text == REPLY
    assert completion.usage is None
    assert client.usage == []


class _PresenceRefusedClient(FakeAddonClient):
    def relay_presence_checked(self, user_id: int, kind: str) -> bool:
        raise CoreError("host-detail-that-must-not-leak")


class _EnqueueRefusedClient(FakeAddonClient):
    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int:
        raise CoreError("host-detail-that-must-not-leak")


def test_core_unreachable_at_presence_check_is_relay_offline() -> None:
    client = _PresenceRefusedClient()
    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        _provider(client, FakeClock(), []).complete(SYSTEM, USER)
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
        _provider(client, FakeClock(), []).complete(SYSTEM, USER)
    assert info.value.code == "relay_offline"
    assert str(info.value) == UNREACHABLE_MESSAGE
    assert enqueued == []


def test_core_refused_enqueue_is_relay_offline() -> None:
    client = _EnqueueRefusedClient()
    with current_job_user(JOB_USER), pytest.raises(ProviderUnreachable) as info:
        _provider(client, FakeClock(), []).complete(SYSTEM, USER)
    assert str(info.value) == UNREACHABLE_MESSAGE
    assert info.value.code == "relay_offline"


def test_vision_call_sends_the_image_before_the_text() -> None:
    client = FakeAddonClient(states=[_done(_body())])
    image = b"\x89PNG"
    with current_job_user(JOB_USER):
        _provider(client, FakeClock(), []).complete_vision(SYSTEM, USER, [("image/png", image)])
    payload = json.loads(client.enqueued[0][1])
    blocks = payload["messages"][0]["content"]
    assert blocks[0]["source"]["data"] == base64.b64encode(image).decode("ascii")
    assert blocks[1] == {"type": "text", "text": USER}


def test_build_returns_none_without_a_client() -> None:
    assert build_addon_cloud(_config(), None, lambda _event: None, lambda _line: None) is None


def test_build_returns_none_without_the_addon_section() -> None:
    config = Config(sections={"provider_anthropic": {"model_name": MODEL, "max_tokens": 1024}})
    client = FakeAddonClient()
    assert build_addon_cloud(config, client, lambda _event: None, lambda _line: None) is None


def test_build_wraps_the_provider_in_the_guard() -> None:
    client = FakeAddonClient()
    built = build_addon_cloud(_config(), client, lambda _event: None, lambda _line: None)
    assert isinstance(built, GuardedProvider)
    assert built.is_cloud is True
    assert built.name == "anthropic_addon"
