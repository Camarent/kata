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
from kata_worker.providers.base import Completion, ProviderUnreachable, TokenUsage, UsageProvider

SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."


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
