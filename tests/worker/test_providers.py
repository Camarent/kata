"""Provider protocol: LocalProvider speaks to the fake OpenAI-compatible model; FakeProvider scripts replies."""

from __future__ import annotations

import json
import socket
from collections.abc import Callable, Iterator

import httpx
import pytest
from fakes import fake_model as fake_model_module
from fakes.fake_model import FakeModel
from fakes.fake_provider import EXHAUSTED_MESSAGE, FakeProvider
from kata_core.config import EXAMPLE_PATH, load_config
from kata_worker.model import ModelError
from kata_worker.providers import TASK_CLASSES, LocalProvider, Provider, ProviderError
from kata_worker.providers import local as local_module
from kata_worker.providers.anthropic import (
    AnthropicProvider,
    body_text,
    body_usage,
    messages_payload,
)
from kata_worker.providers.base import Completion, ProviderUnreachable, TokenUsage, UsageProvider
from kata_worker.providers.breaker import CircuitBreaker
from kata_worker.providers.policy import Policy
from kata_worker.providers.router import Routed, RouteExhausted, Router

SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."
ANTHROPIC_KEY = "sk-test-secret-key"
ANTHROPIC_BASE = "https://api.test"
ANTHROPIC_KEY_ENV = "KATA_ANTHROPIC_API_KEY"


@pytest.fixture
def refused_url() -> Iterator[str]:
    """A loopback port with nothing listening: bound, then closed before the call."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", 0))
        host, port = sock.getsockname()[:2]
    finally:
        sock.close()
    yield f"http://{host}:{port}"


def _provider(base_url: str, timeout: str | None = None) -> LocalProvider:
    env = {"KATA_MODEL_BASE_URL": base_url}
    if timeout is not None:
        env["KATA_MODEL_TIMEOUT_SECONDS"] = timeout
    return LocalProvider(load_config(EXAMPLE_PATH, env=env))


def test_task_classes_are_fixed() -> None:
    assert TASK_CLASSES == (
        "tag",
        "explain",
        "summary",
        "batch",
        "generate_course",
        "extract_syllabus",
        "scan_classify",
        "scan_extract",
        "quiz_generate",
        "vision",
        "exam_analyse",
    )


def test_local_provider_identity_and_protocol() -> None:
    provider = _provider("http://127.0.0.1:9")

    assert provider.name == "local"
    assert provider.is_cloud is False
    assert isinstance(provider, Provider)


def test_local_complete_posts_system_and_user_and_returns_reply(fake_model: FakeModel) -> None:
    fake_model.add_reply("TCP is a reliable byte stream.")

    reply = _provider(fake_model.url).complete(SYSTEM, USER)

    assert reply == "TCP is a reliable byte stream."
    request = fake_model.requests[0]
    assert request.path == fake_model_module.CHAT_PATH
    assert request.body["model"] == "local-model"
    assert request.body["messages"] == [
        {"role": "system", "content": SYSTEM},
        {"role": "user", "content": USER},
    ]


def test_local_transport_serves_reply_without_socket() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        body = {"choices": [{"message": {"role": "assistant", "content": "in-memory reply"}}]}
        return httpx.Response(200, json=body)

    config = load_config(EXAMPLE_PATH, env={"KATA_MODEL_BASE_URL": "http://model.test"})
    provider = LocalProvider(config, transport=httpx.MockTransport(handler))

    assert provider.complete(SYSTEM, USER) == "in-memory reply"
    assert len(seen) == 1
    assert str(seen[0].url) == f"http://model.test{fake_model_module.CHAT_PATH}"
    assert json.loads(seen[0].content)["messages"] == [
        {"role": "system", "content": SYSTEM},
        {"role": "user", "content": USER},
    ]


def test_local_non_200_raises_provider_error(fake_model: FakeModel) -> None:
    fake_model.add_reply(500)

    with pytest.raises(ProviderError, match="status 500"):
        _provider(fake_model.url).complete(SYSTEM, USER)


def test_local_unreadable_body_raises_provider_error(
    fake_model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_model.add_reply("ignored")

    def unreadable(response: httpx.Response) -> str:
        raise ModelError("model reply has no message content")

    monkeypatch.setattr(local_module, "reply_content", unreadable)

    with pytest.raises(ProviderError, match="no message content"):
        _provider(fake_model.url).complete(SYSTEM, USER)


def test_local_timeout_raises_provider_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("no reply", request=request)

    config = load_config(
        EXAMPLE_PATH,
        env={"KATA_MODEL_BASE_URL": "http://model.test", "KATA_MODEL_TIMEOUT_SECONDS": "1"},
    )
    provider = LocalProvider(config, transport=httpx.MockTransport(handler))

    with pytest.raises(ProviderError, match="timed out"):
        provider.complete(SYSTEM, USER)


def test_local_refused_connection_raises_provider_error(refused_url: str) -> None:
    with pytest.raises(ProviderUnreachable, match="not reachable"):
        _provider(refused_url).complete(SYSTEM, USER)


def test_fake_provider_returns_script_in_order_and_records_calls() -> None:
    fake = FakeProvider(script=["first", "second"])

    assert fake.complete(SYSTEM, USER) == "first"
    assert fake.complete("s2", "u2") == "second"
    assert fake.calls == [(SYSTEM, USER), ("s2", "u2")]


def test_fake_provider_raises_scripted_error() -> None:
    fake = FakeProvider(script=[ProviderError("boom")])

    with pytest.raises(ProviderError, match="boom"):
        fake.complete(SYSTEM, USER)
    assert fake.calls == [(SYSTEM, USER)]


def test_fake_provider_exhausted_raises() -> None:
    fake = FakeProvider()

    with pytest.raises(ProviderError, match=EXHAUSTED_MESSAGE):
        fake.complete(SYSTEM, USER)


def test_fake_provider_satisfies_protocol() -> None:
    assert isinstance(FakeProvider(name="fake", is_cloud=True), Provider)


def test_fake_provider_reports_scripted_usage_per_call() -> None:
    usage = TokenUsage(input_tokens=5, output_tokens=2)
    fake = FakeProvider(script=["a", "b"], usage_script=[usage])

    first = fake.complete_with_usage(SYSTEM, USER)
    second = fake.complete_with_usage(SYSTEM, USER)

    assert first == Completion(text="a", usage=usage)
    assert second == Completion(text="b", usage=None)


def test_fake_provider_satisfies_usage_protocol() -> None:
    assert isinstance(FakeProvider(), UsageProvider)


def _anthropic(
    handler: Callable[[httpx.Request], httpx.Response],
    key: str | None = ANTHROPIC_KEY,
    extra: dict[str, str] | None = None,
) -> AnthropicProvider:
    """Anthropic provider on an in-process MockTransport: no socket, no network."""
    env = {"KATA_PROVIDER_ANTHROPIC_BASE_URL": ANTHROPIC_BASE, **(extra or {})}
    if key is not None:
        env[ANTHROPIC_KEY_ENV] = key
    config = load_config(EXAMPLE_PATH, env=env)
    return AnthropicProvider(config, env=env, transport=httpx.MockTransport(handler))


def _reply(content: list[dict[str, str]]) -> Callable[[httpx.Request], httpx.Response]:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"id": "msg_1", "content": content})

    return handler


def test_anthropic_identity_and_protocol() -> None:
    provider = _anthropic(_reply([{"type": "text", "text": "x"}]))

    assert provider.name == "anthropic"
    assert provider.is_cloud is True
    assert isinstance(provider, Provider)


def test_anthropic_request_shape_carries_key_and_version() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"content": [{"type": "text", "text": "ok"}]})

    _anthropic(handler).complete(SYSTEM, USER)

    request = seen[0]
    assert request.method == "POST"
    assert str(request.url) == f"{ANTHROPIC_BASE}/v1/messages"
    assert request.headers["x-api-key"] == ANTHROPIC_KEY
    assert request.headers["anthropic-version"] == "2023-06-01"
    body = json.loads(request.content)
    assert body["model"] == "claude-haiku-5-5"
    assert body["max_tokens"] > 0
    assert body["system"] == SYSTEM
    assert body["messages"] == [{"role": "user", "content": USER}]


def test_anthropic_cache_system_off_sends_plain_system_string() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"content": [{"type": "text", "text": "ok"}]})

    _anthropic(handler).complete(SYSTEM, USER)

    assert json.loads(seen[0].content)["system"] == SYSTEM


def test_anthropic_cache_system_on_marks_system_block_ephemeral() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"content": [{"type": "text", "text": "ok"}]})

    _anthropic(handler, extra={"KATA_PROVIDER_ANTHROPIC_CACHE_SYSTEM": "true"}).complete(
        SYSTEM, USER
    )

    assert json.loads(seen[0].content)["system"] == [
        {"type": "text", "text": SYSTEM, "cache_control": {"type": "ephemeral"}}
    ]


def test_anthropic_reply_joins_text_blocks_and_skips_other_blocks() -> None:
    content = [
        {"type": "text", "text": "TCP is "},
        {"type": "tool_use", "text": "ignored"},
        {"type": "text", "text": "a reliable byte stream."},
    ]

    reply = _anthropic(_reply(content)).complete(SYSTEM, USER)

    assert reply == "TCP is a reliable byte stream."


def test_anthropic_401_raises_provider_error_without_key() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"message": "invalid x-api-key"}})

    with pytest.raises(ProviderError, match="status 401") as info:
        _anthropic(handler).complete(SYSTEM, USER)
    assert ANTHROPIC_KEY not in str(info.value)


def test_anthropic_timeout_raises_provider_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("read timed out", request=request)

    with pytest.raises(ProviderError, match="timed out"):
        _anthropic(handler).complete(SYSTEM, USER)


def test_anthropic_unreadable_body_raises_provider_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>not json</html>")

    with pytest.raises(ProviderError, match="content blocks"):
        _anthropic(handler).complete(SYSTEM, USER)


def test_anthropic_reply_without_text_block_raises_provider_error() -> None:
    with pytest.raises(ProviderError, match="text block"):
        _anthropic(_reply([{"type": "tool_use", "text": "x"}])).complete(SYSTEM, USER)


def test_anthropic_missing_key_raises_at_construction() -> None:
    with pytest.raises(ProviderError, match="API key missing") as info:
        _anthropic(_reply([]), key=None)
    assert ANTHROPIC_KEY_ENV in str(info.value)


def test_anthropic_key_absent_from_error_text() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"refused for {ANTHROPIC_BASE}")

    with pytest.raises(ProviderError) as info:
        _anthropic(handler).complete(SYSTEM, USER)
    assert ANTHROPIC_KEY not in str(info.value)
    assert ANTHROPIC_KEY not in repr(info.value)


def _usage_reply(body: dict[str, object]) -> Callable[[httpx.Request], httpx.Response]:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"content": [{"type": "text", "text": "hi"}], **body})

    return handler


def test_anthropic_complete_with_usage_reports_all_counts() -> None:
    usage = {
        "input_tokens": 11,
        "output_tokens": 7,
        "cache_creation_input_tokens": 3,
        "cache_read_input_tokens": 4,
    }

    completion = _anthropic(_usage_reply({"usage": usage})).complete_with_usage(SYSTEM, USER)

    assert completion == Completion(
        text="hi",
        usage=TokenUsage(
            input_tokens=11,
            output_tokens=7,
            cache_creation_input_tokens=3,
            cache_read_input_tokens=4,
        ),
    )


def test_anthropic_cache_counts_default_to_zero_when_absent() -> None:
    usage = {"input_tokens": 11, "output_tokens": 7}

    completion = _anthropic(_usage_reply({"usage": usage})).complete_with_usage(SYSTEM, USER)

    assert completion.usage == TokenUsage(input_tokens=11, output_tokens=7)


def test_anthropic_complete_returns_text_and_ignores_usage() -> None:
    usage = {"input_tokens": 1, "output_tokens": 1}

    assert _anthropic(_usage_reply({"usage": usage})).complete(SYSTEM, USER) == "hi"


def test_anthropic_usage_absent_is_none() -> None:
    completion = _anthropic(_usage_reply({})).complete_with_usage(SYSTEM, USER)

    assert completion == Completion(text="hi", usage=None)


@pytest.mark.parametrize(
    "usage",
    [
        "oops",
        ["input_tokens", 1],
        {"output_tokens": 7},
        {"input_tokens": "11", "output_tokens": 7},
        {"input_tokens": 11, "output_tokens": -1},
        {"input_tokens": True, "output_tokens": 7},
        {"input_tokens": 11, "output_tokens": 7, "cache_read_input_tokens": "x"},
    ],
)
def test_anthropic_malformed_usage_is_none_and_keeps_text(usage: object) -> None:
    completion = _anthropic(_usage_reply({"usage": usage})).complete_with_usage(SYSTEM, USER)

    assert completion == Completion(text="hi", usage=None)


def _local_with_env(
    handler: Callable[[httpx.Request], httpx.Response], env: dict[str, str]
) -> LocalProvider:
    config = load_config(EXAMPLE_PATH, env={"KATA_MODEL_BASE_URL": "http://model.test", **env})
    return LocalProvider(config, transport=httpx.MockTransport(handler))


def _local_choice_handler(
    seen: list[httpx.Request], choice: dict[str, object]
) -> Callable[[httpx.Request], httpx.Response]:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"choices": [choice]})

    return handler


def test_local_reasoning_effort_sent_when_set() -> None:
    seen: list[httpx.Request] = []
    handler = _local_choice_handler(seen, {"message": {"content": "ok"}})

    _local_with_env(handler, {"KATA_MODEL_REASONING_EFFORT": "none"}).complete(SYSTEM, USER)

    assert json.loads(seen[0].content)["reasoning_effort"] == "none"


def test_local_reasoning_effort_omitted_when_empty() -> None:
    seen: list[httpx.Request] = []
    handler = _local_choice_handler(seen, {"message": {"content": "ok"}})

    _local_with_env(handler, {"KATA_MODEL_REASONING_EFFORT": ""}).complete(SYSTEM, USER)

    assert "reasoning_effort" not in json.loads(seen[0].content)


def test_local_empty_reply_at_length_raises_provider_error() -> None:
    handler = _local_choice_handler([], {"message": {"content": ""}, "finish_reason": "length"})

    with pytest.raises(ProviderError, match="finish_reason is length"):
        _local_with_env(handler, {}).complete(SYSTEM, USER)


def test_local_empty_reply_at_length_names_max_tokens() -> None:
    handler = _local_choice_handler([], {"message": {"content": ""}, "finish_reason": "length"})

    with pytest.raises(
        ProviderError, match="is empty and finish_reason is length: raise max_tokens"
    ):
        _local_with_env(handler, {}).complete(SYSTEM, USER)


def test_local_empty_reply_at_stop_is_returned_as_is() -> None:
    handler = _local_choice_handler([], {"message": {"content": ""}, "finish_reason": "stop"})

    assert _local_with_env(handler, {}).complete(SYSTEM, USER) == ""


def test_anthropic_empty_reply_at_max_tokens_raises_provider_error() -> None:
    body = {"content": [{"type": "thinking", "text": "x"}], "stop_reason": "max_tokens"}

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=body)

    with pytest.raises(ProviderError, match="stop_reason is max_tokens"):
        _anthropic(handler).complete(SYSTEM, USER)


def test_anthropic_partial_reply_at_max_tokens_raises_provider_error() -> None:
    body = {"content": [{"type": "text", "text": "half an ans"}], "stop_reason": "max_tokens"}

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=body)

    with pytest.raises(ProviderError, match="was cut short and stop_reason is max_tokens"):
        _anthropic(handler).complete(SYSTEM, USER)


def test_anthropic_request_sends_max_tokens_from_config() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"content": [{"type": "text", "text": "ok"}]})

    extra = {"KATA_PROVIDER_ANTHROPIC_MAX_TOKENS": "2048"}
    _anthropic(handler, extra=extra).complete(SYSTEM, USER)

    assert json.loads(seen[0].content)["max_tokens"] == 2048


def _local_on_transport(handler: Callable[[httpx.Request], httpx.Response]) -> LocalProvider:
    config = load_config(EXAMPLE_PATH, env={"KATA_MODEL_BASE_URL": "http://model.test"})
    return LocalProvider(config, transport=httpx.MockTransport(handler))


def test_local_connect_error_raises_provider_unreachable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    with pytest.raises(ProviderUnreachable, match="not reachable"):
        _local_on_transport(handler).complete(SYSTEM, USER)


def test_local_read_timeout_raises_provider_unreachable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("read timed out", request=request)

    with pytest.raises(ProviderUnreachable, match="timed out"):
        _local_on_transport(handler).complete(SYSTEM, USER)


def test_local_bad_status_stays_plain_provider_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": "loading"})

    with pytest.raises(ProviderError, match="status 503") as info:
        _local_on_transport(handler).complete(SYSTEM, USER)
    assert not isinstance(info.value, ProviderUnreachable)


def test_local_request_carries_connect_and_read_timeouts() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]})

    config = load_config(
        EXAMPLE_PATH,
        env={
            "KATA_MODEL_BASE_URL": "http://model.test",
            "KATA_MODEL_TIMEOUT_SECONDS": "45",
            "KATA_MODEL_CONNECT_TIMEOUT_SECONDS": "2",
        },
    )
    LocalProvider(config, transport=httpx.MockTransport(handler)).complete(SYSTEM, USER)

    assert seen[0].extensions["timeout"]["connect"] == 2.0
    assert seen[0].extensions["timeout"]["read"] == 45.0


def test_local_unreachable_costs_one_call_per_cooldown_while_reachable_local_answers() -> None:
    cooldown = 120.0
    now = [0.0]
    down = [True]
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if down[0]:
            raise httpx.ConnectError("connection refused", request=request)
        return httpx.Response(200, json={"choices": [{"message": {"content": "local says"}}]})

    config = load_config(EXAMPLE_PATH, env={"KATA_MODEL_BASE_URL": "http://model.test"})
    breaker = CircuitBreaker(cooldown_seconds=cooldown, clock=lambda: now[0])
    router = Router(
        {"explain": ("local",)},
        {"local": LocalProvider(config, transport=httpx.MockTransport(handler))},
        Policy.from_config(config, {}),
        [].append,
        breaker=breaker,
    )

    for _ in range(3):
        with pytest.raises(RouteExhausted):
            router.route("explain", SYSTEM, USER)
    assert len(seen) == 1

    now[0] += cooldown
    down[0] = False
    assert router.route("explain", SYSTEM, USER) == Routed(reply="local says", provider="local")
    assert len(seen) == 2


def test_messages_payload_sends_temperature_only_when_set() -> None:
    payload = messages_payload("m1", 64, "sys", "hi")
    assert payload == {
        "model": "m1",
        "max_tokens": 64,
        "system": "sys",
        "messages": [{"role": "user", "content": "hi"}],
    }
    assert messages_payload("m1", 64, "sys", "hi", 0.2)["temperature"] == 0.2


def test_body_text_joins_text_blocks_and_skips_other_blocks() -> None:
    body = {
        "content": [
            {"type": "text", "text": "Hello "},
            {"type": "tool_use", "id": "x"},
            {"type": "text", "text": "world"},
        ],
        "stop_reason": "end_turn",
    }
    assert body_text(body) == "Hello world"


def test_body_text_cut_off_at_max_tokens_raises_provider_error() -> None:
    body = {"content": [{"type": "text", "text": "partial"}], "stop_reason": "max_tokens"}
    with pytest.raises(ProviderError, match="max_tokens"):
        body_text(body)


def test_body_text_rejects_non_dict_and_missing_content() -> None:
    with pytest.raises(ProviderError):
        body_text(["content"])
    with pytest.raises(ProviderError):
        body_text({"stop_reason": "end_turn"})


def test_body_usage_reads_counts_and_none_when_missing() -> None:
    usage = body_usage(
        {"usage": {"input_tokens": 3, "output_tokens": 5, "cache_read_input_tokens": 7}}
    )
    assert usage == TokenUsage(
        input_tokens=3,
        output_tokens=5,
        cache_creation_input_tokens=0,
        cache_read_input_tokens=7,
    )
    assert body_usage({"content": []}) is None
    assert body_usage(["usage"]) is None
    assert body_usage({"usage": {"input_tokens": "3", "output_tokens": 5}}) is None
