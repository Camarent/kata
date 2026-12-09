"""Worker core client relay calls: enqueue and poll over /relay/calls, a 4xx raises CoreError."""

from __future__ import annotations

import json
from typing import Any

import pytest
from fakes.fake_token import StaticToken
from kata_core.config import Config
from kata_core.relay.contract import NeutralResult
from kata_worker.core_client import RELAY_KIND, CoreClient, CoreError, RelayCallState
from kata_worker.providers.base import TokenUsage

CORE_URL = "http://127.0.0.1:8080"
TOKEN = "worker-test-token"
RELAY_CHAT_KIND = RELAY_KIND


class FakeResponse:
    def __init__(self, status: int, payload: Any) -> None:
        self.status = status
        self._body = json.dumps(payload).encode() if payload is not None else b""

    def read(self, _amount: int | None = None) -> bytes:
        return self._body

    def getheader(self, _name: str, default: str = "") -> str:
        return "application/json"


class FakeConnection:
    """Stands in for the loopback connection: records each request and answers from a canned queue."""

    def __init__(self, answers: list[FakeResponse]) -> None:
        self._answers = answers
        self.sent: list[tuple[str, str, bytes | None, dict[str, str]]] = []

    def request(self, method: str, path: str, body: bytes | None, headers: dict[str, str]) -> None:
        self.sent.append((method, path, body, headers))

    def getresponse(self) -> FakeResponse:
        return self._answers.pop(0)

    def close(self) -> None:
        pass


def _client(
    monkeypatch: pytest.MonkeyPatch, answers: list[FakeResponse]
) -> tuple[CoreClient, FakeConnection]:
    cfg = Config(
        sections={
            "worker": {
                "core_url": CORE_URL,
                "core_hosts": [],
                "request_timeout_seconds": 5,
                "poll_interval_seconds": 1,
            }
        }
    )
    client = CoreClient(cfg, token_source=StaticToken(TOKEN))
    conn = FakeConnection(answers)
    monkeypatch.setattr(client, "_connect", lambda: conn)
    return client, conn


def test_enqueue_relay_call_posts_user_and_request_and_returns_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, conn = _client(monkeypatch, [FakeResponse(200, {"id": 41})])

    call_id = client.enqueue_relay_call(user_id=3, request="explain osmosis")

    assert call_id == 41
    method, path, body, headers = conn.sent[0]
    assert (method, path) == ("POST", "/relay/calls")
    assert json.loads(body or b"") == {
        "user_id": 3,
        "request": "explain osmosis",
        "kind": RELAY_CHAT_KIND,
    }
    assert headers["Authorization"] == f"Bearer {TOKEN}"


def test_poll_relay_call_returns_answer_when_done(monkeypatch: pytest.MonkeyPatch) -> None:
    client, conn = _client(
        monkeypatch, [FakeResponse(200, {"status": "done", "output": {"answer": "pressure"}})]
    )

    state = client.poll_relay_call(41, user_id=3)

    assert state == RelayCallState(state="done", answer="pressure", reason=None)
    method, path, body, _ = conn.sent[0]
    assert (method, path, body) == ("GET", "/relay/calls/41?user_id=3", None)


def test_poll_relay_call_returns_reason_when_failed(monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _client(
        monkeypatch, [FakeResponse(200, {"status": "failed", "output": {"reason": "model_error"}})]
    )

    state = client.poll_relay_call(41, user_id=3)

    assert state == RelayCallState(state="failed", answer=None, reason="model_error")


def test_poll_relay_call_returns_v2_result_as_answer_json(monkeypatch: pytest.MonkeyPatch) -> None:
    output = {"v": 2, "engine": "local", "text": "x", "usage": None}
    client, _ = _client(monkeypatch, [FakeResponse(200, {"status": "done", "output": output})])

    state = client.poll_relay_call(41, user_id=3)

    assert state.state == "done"
    assert state.answer is not None
    assert NeutralResult.model_validate_json(state.answer) == NeutralResult(
        v=2, engine="local", text="x", usage=None
    )


def test_poll_relay_call_without_output_is_queued_state(monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _client(monkeypatch, [FakeResponse(200, {"status": "queued", "output": None})])

    state = client.poll_relay_call(41, user_id=3)

    assert state == RelayCallState(state="queued", answer=None, reason=None)


def test_enqueue_relay_call_over_cap_is_core_error(monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _client(monkeypatch, [FakeResponse(413, {"detail": "too large"})])

    with pytest.raises(CoreError, match="413"):
        client.enqueue_relay_call(user_id=3, request="x" * 10)


def test_poll_relay_call_unknown_is_core_error(monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _client(monkeypatch, [FakeResponse(404, {"detail": "relay call not found"})])

    with pytest.raises(CoreError, match="404"):
        client.poll_relay_call(99, user_id=3)


def test_relay_presence_reads_polled_recently_of_the_user(monkeypatch: pytest.MonkeyPatch) -> None:
    client, conn = _client(monkeypatch, [FakeResponse(200, {"polled_recently": True})])

    present = client.relay_presence(user_id=3)

    assert present is True
    method, path, body, _ = conn.sent[0]
    assert (method, path, body) == (
        "GET",
        f"/relay/presence?user_id=3&kind={RELAY_CHAT_KIND}",
        None,
    )


def test_relay_presence_is_false_when_the_add_on_is_not_polling(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = _client(monkeypatch, [FakeResponse(200, {"polled_recently": False})])

    assert client.relay_presence(user_id=3) is False


def test_relay_presence_is_false_when_the_core_refuses(monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _client(monkeypatch, [FakeResponse(500, {"detail": "boom"})])

    assert client.relay_presence(user_id=3) is False


def test_enqueue_relay_call_defaults_to_the_relay_chat_kind(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, conn = _client(monkeypatch, [FakeResponse(200, {"id": 41})])

    client.enqueue_relay_call(user_id=3, request="explain osmosis")

    _, _, body, _ = conn.sent[0]
    assert json.loads(body or b"")["kind"] == RELAY_CHAT_KIND


def test_enqueue_relay_call_sends_the_given_kind(monkeypatch: pytest.MonkeyPatch) -> None:
    client, conn = _client(monkeypatch, [FakeResponse(200, {"id": 41})])

    client.enqueue_relay_call(user_id=3, request="explain osmosis", kind="relay.other")

    _, _, body, _ = conn.sent[0]
    assert json.loads(body or b"") == {
        "user_id": 3,
        "request": "explain osmosis",
        "kind": "relay.other",
    }


def test_relay_presence_queries_the_relay_chat_kind_by_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, conn = _client(monkeypatch, [FakeResponse(200, {"polled_recently": True})])

    client.relay_presence(user_id=3)

    _, path, _, _ = conn.sent[0]
    assert path == f"/relay/presence?user_id=3&kind={RELAY_CHAT_KIND}"


def test_relay_presence_sends_the_given_kind(monkeypatch: pytest.MonkeyPatch) -> None:
    client, conn = _client(monkeypatch, [FakeResponse(200, {"polled_recently": False})])

    client.relay_presence(user_id=3, kind="relay.other")

    _, path, _, _ = conn.sent[0]
    assert path == "/relay/presence?user_id=3&kind=relay.other"


def test_record_addon_usage_posts_model_and_token_counts_under_the_bound_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, conn = _client(monkeypatch, [FakeResponse(204, None)])
    usage = TokenUsage(input_tokens=10, output_tokens=4, cache_read_input_tokens=2)

    with client.serving(7, None):
        client.record_addon_usage("model-x", usage)

    method, path, body, _ = conn.sent[0]
    assert (method, path) == ("POST", "/jobs/7/usage/addon")
    assert json.loads(body or b"") == {
        "model": "model-x",
        "input_tokens": 10,
        "output_tokens": 4,
        "cache_creation_input_tokens": 0,
        "cache_read_input_tokens": 2,
    }


def test_record_addon_usage_over_500_is_core_error(monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _client(monkeypatch, [FakeResponse(500, {"detail": "boom"})])

    with client.serving(7, None), pytest.raises(CoreError, match="500"):
        client.record_addon_usage("model-x", TokenUsage())
