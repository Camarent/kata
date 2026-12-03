"""LearnClient against a stub learn platform: a http.server thread plus its own token endpoint."""

from __future__ import annotations

import base64
import json
import socket
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qsl, unquote_plus, urlsplit

import httpx
import pytest
from kata_core.config import Config
from kata_core.learn.client import (
    BundleRejected,
    LearnClient,
    Misconfigured,
    NetworkError,
    NotFound,
    UpstreamError,
    learn_client,
    token_sources,
)
from kata_core.learn.credentials import TokenSource

SECRET_ENV = "KATA_TEST_LEARN_SECRET"
SECRET = "s3cret-value"
TOKEN = "tok-123"


@dataclass
class StubPlatform:
    """Routes the stub learn platform answers from, and what it saw."""

    replies: dict[tuple[str, str], tuple[int, Any]] = field(default_factory=dict)
    # Answers used first, in order, before `replies`: one per request on that method and path.
    queued: dict[tuple[str, str], list[tuple[int, Any]]] = field(default_factory=dict)
    seen: list[dict[str, Any]] = field(default_factory=list)


def _contract_refusal(
    method: str, path: str, query: dict[str, str], raw: bytes
) -> tuple[int, Any] | None:
    """The refusal the learn platform gives a request that breaks its contract, or None when it is fine."""
    if method == "GET" and path.endswith("/topic-stats") and "user" not in query:
        return 400, {"error": "missing_user"}
    if method == "PUT" and path.endswith("/source"):
        if "owner" not in query:
            return 422, {"error": "invalid_owner"}
        try:
            body = json.loads(raw)
        except ValueError:
            return 400, {"error": "invalid_bundle"}
        if not isinstance(body, dict) or not isinstance(body.get("files"), dict):
            return 400, {"error": "invalid_bundle"}
    return None


def _handler(stub_platform: StubPlatform) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            return

        def _serve(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b""
            parts = urlsplit(self.path)
            path = parts.path
            query = dict(parse_qsl(parts.query))
            stub_platform.seen.append(
                {
                    "method": self.command,
                    "path": self.path,
                    "auth": self.headers.get("Authorization"),
                    "body": raw.decode() if raw else "",
                }
            )
            if path == "/token":
                status, payload = 200, {"access_token": TOKEN, "expires_in": 3600}
            else:
                queued = stub_platform.queued.get((self.command, path))
                status, payload = _contract_refusal(self.command, path, query, raw) or (
                    queued.pop(0)
                    if queued
                    else stub_platform.replies.get(
                        (self.command, path), (404, {"error": "not_found"})
                    )
                )
            data = b"" if payload is None else json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            self._serve()

        def do_PUT(self) -> None:
            self._serve()

        def do_POST(self) -> None:
            self._serve()

        def do_DELETE(self) -> None:
            self._serve()

    return Handler


@pytest.fixture
def stub_platform() -> Iterator[tuple[StubPlatform, str]]:
    state = StubPlatform()
    server = ThreadingHTTPServer(("127.0.0.1", 0), _handler(state))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        yield state, base
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def _config(base_url: str, **overrides: Any) -> Config:
    learn: dict[str, Any] = {
        "base_url": base_url,
        "token_endpoint": base_url + "/token" if base_url else "",
        "client_id": "kata-client",
        "client_secret_env": SECRET_ENV,
        "client_secret_file": "",
        "resource": "",
        "audience": "",
        "topic_stats_scope": "topic-stats:read",
        "publish_scope": "courses:write",
        "publish_client_id": "",
        "token_leeway_seconds": 60,
        "http_timeout_seconds": 2,
        "course_prefix": "pre-",
        "open_url_template": "https://learn.invalid/{learn_course_id}/",
        "poll_delay_seconds": 2,
        "poll_max_attempts": 30,
        "topic_stats_path": "/api/v1/courses/{course}/topic-stats",
        "source_path": "/api/v1/courses/{course}/source",
        "build_path": "/api/v1/courses/{course}/build",
        "course_path": "/api/v1/courses/{course}",
    }
    learn.update(overrides)
    return Config(sections={"learn_api": learn, "oidc": {"issuer": ""}})


def _client(cfg: Config, monkeypatch: pytest.MonkeyPatch) -> LearnClient:
    monkeypatch.setenv(SECRET_ENV, SECRET)
    made: dict[tuple[str, str], TokenSource] = {}

    def factory(client_id: str, scope: str) -> TokenSource:
        key = (client_id, scope)
        if key not in made:
            made[key] = TokenSource(cfg, client_id, scope, "")
        return made[key]

    return LearnClient(cfg, factory)


def test_disabled_when_base_url_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(_config(""), monkeypatch)
    assert client.disabled() is True
    with pytest.raises(Misconfigured):
        client.topic_stats("algebra", "alice")


@pytest.mark.parametrize(
    "base_url", ["http://learn.example", "ftp://learn.example", "https://user:pw@learn.example"]
)
def test_unsafe_base_url_is_not_called(base_url: str, monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(_config(base_url, token_endpoint="https://idp.example/token"), monkeypatch)
    with pytest.raises(Misconfigured, match="learn_api.base_url"):
        client.topic_stats("algebra", "alice")


def test_topic_stats_sends_bearer_and_scope_token(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.replies[("GET", "/api/v1/courses/pre-algebra/topic-stats")] = (200, {"known": 3})
    client = _client(_config(base), monkeypatch)
    assert client.disabled() is False
    assert client.topic_stats("algebra", "alice") == {"known": 3}
    call = state.seen[-1]
    assert call["path"] == "/api/v1/courses/pre-algebra/topic-stats?user=alice"
    assert call["auth"] == f"Bearer {TOKEN}"


def test_401_forgets_token_and_retries_once(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.queued[("GET", "/api/v1/courses/pre-algebra/topic-stats")] = [
        (401, {"error": "token_expired"}),
        (200, {"known": 3}),
    ]
    state.replies[("GET", "/api/v1/courses/pre-algebra/topic-stats")] = (200, {"known": 3})
    client = _client(_config(base), monkeypatch)
    assert client.topic_stats("algebra", "alice") == {"known": 3}
    token_requests = [call for call in state.seen if call["path"] == "/token"]
    stat_requests = [call for call in state.seen if "topic-stats" in call["path"]]
    assert len(stat_requests) == 2
    assert len(token_requests) == 2


def test_second_401_raises_misconfigured_without_a_third_try(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.queued[("GET", "/api/v1/courses/pre-algebra/topic-stats")] = [
        (401, {"error": "token_expired"}),
        (401, {"error": "token_expired"}),
    ]
    client = _client(_config(base), monkeypatch)
    with pytest.raises(Misconfigured, match="HTTP 401"):
        client.topic_stats("algebra", "alice")
    stat_requests = [call for call in state.seen if "topic-stats" in call["path"]]
    assert len(stat_requests) == 2


def test_put_source_returns_build_id(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.replies[("PUT", "/api/v1/courses/pre-algebra/source")] = (202, {"build_id": "b-9"})
    client = _client(_config(base, publish_client_id="publisher"), monkeypatch)
    assert client.put_source("algebra", "owner-1", {"lessons": 2}) == "b-9"
    call = state.seen[-1]
    assert call["method"] == "PUT"
    assert call["path"] == "/api/v1/courses/pre-algebra/source?owner=owner-1"
    assert json.loads(call["body"]) == {"files": {"lessons": 2}}
    assert call["auth"] == f"Bearer {TOKEN}"


def test_get_build_returns_status_dict(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    reply = {"state": "ready", "error": None, "updated_at": "2026-11-29T10:00:00Z"}
    state.replies[("GET", "/api/v1/courses/pre-algebra/build")] = (200, reply)
    client = _client(_config(base), monkeypatch)
    assert client.get_build("algebra") == reply


def test_delete_course_uses_course_path(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.replies[("DELETE", "/api/v1/courses/pre-algebra")] = (204, None)
    client = _client(_config(base), monkeypatch)
    client.delete_course("algebra")
    assert state.seen[-1]["method"] == "DELETE"
    assert state.seen[-1]["path"] == "/api/v1/courses/pre-algebra"


@pytest.mark.parametrize(
    ("status", "error"),
    [
        (404, NotFound),
        (401, Misconfigured),
        (403, Misconfigured),
        (502, UpstreamError),
        (504, UpstreamError),
    ],
)
def test_error_status_maps_to_typed_error(
    stub_platform: tuple[StubPlatform, str],
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    error: type[Exception],
) -> None:
    state, base = stub_platform
    state.replies[("GET", "/api/v1/courses/pre-algebra/topic-stats")] = (status, {"detail": "x"})
    client = _client(_config(base), monkeypatch)
    with pytest.raises(error) as info:
        client.topic_stats("algebra", "alice")
    if isinstance(info.value, UpstreamError):
        assert info.value.status == status
    assert SECRET not in str(info.value)
    assert TOKEN not in str(info.value)


@pytest.mark.parametrize(
    ("status", "code"),
    [(400, "course_id_mismatch"), (413, "too_large"), (422, "invalid_owner")],
)
def test_bundle_refusal_carries_error_code_without_retry(
    stub_platform: tuple[StubPlatform, str],
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    code: str,
) -> None:
    state, base = stub_platform
    state.replies[("PUT", "/api/v1/courses/pre-algebra/source")] = (status, {"error": code})
    client = _client(_config(base), monkeypatch)
    with pytest.raises(BundleRejected) as info:
        client.put_source("algebra", "owner-1", {"lessons": 2})
    assert info.value.status == status
    assert code in str(info.value)
    assert SECRET not in str(info.value)
    assert [call["method"] for call in state.seen if call["path"] != "/token"] == ["PUT"]


def test_bundle_refusal_without_error_code_still_raises(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.replies[("PUT", "/api/v1/courses/pre-algebra/source")] = (400, ["not", "a", "dict"])
    client = _client(_config(base), monkeypatch)
    with pytest.raises(BundleRejected) as info:
        client.put_source("algebra", "owner-1", {"lessons": 2})
    assert info.value.code == "unknown"


@pytest.mark.parametrize("status", [401, 403])
def test_auth_refusal_is_logged_without_token(
    stub_platform: tuple[StubPlatform, str],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    status: int,
) -> None:
    state, base = stub_platform
    state.replies[("GET", "/api/v1/courses/pre-algebra/topic-stats")] = (status, {"error": "x"})
    client = _client(_config(base), monkeypatch)
    with caplog.at_level("WARNING", logger="kata_core.learn.client"), pytest.raises(Misconfigured):
        client.topic_stats("algebra", "alice")
    assert f"HTTP {status}" in caplog.text
    assert TOKEN not in caplog.text
    assert SECRET not in caplog.text


def _closed_port() -> int:
    """A local port with nothing listening: bind, read the number, close again."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def test_network_refused_maps_to_network_error(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    _, base = stub_platform
    # The token endpoint stays on the live stub server, so only the platform call is refused.
    cfg = _config(f"http://127.0.0.1:{_closed_port()}", token_endpoint=base + "/token")
    client = _client(cfg, monkeypatch)
    with pytest.raises(NetworkError):
        client.topic_stats("algebra", "alice")


def test_token_endpoint_unreachable_maps_to_network_error(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.replies[("GET", "/api/v1/courses/pre-algebra/topic-stats")] = (200, {"known": 3})
    cfg = _config(base, token_endpoint=f"http://127.0.0.1:{_closed_port()}/token")
    client = _client(cfg, monkeypatch)
    with pytest.raises(NetworkError) as info:
        client.topic_stats("algebra", "alice")
    assert not isinstance(info.value, Misconfigured)
    assert SECRET not in str(info.value)


@pytest.mark.parametrize(
    ("token_path", "status", "error"),
    [("/token-down", 503, NetworkError), ("/token-bad", 400, Misconfigured)],
)
def test_token_endpoint_status_maps_to_typed_error(
    stub_platform: tuple[StubPlatform, str],
    monkeypatch: pytest.MonkeyPatch,
    token_path: str,
    status: int,
    error: type[Exception],
) -> None:
    state, base = stub_platform
    state.replies[("POST", token_path)] = (status, {"error": "x"})
    client = _client(_config(base, token_endpoint=base + token_path), monkeypatch)
    with pytest.raises(error) as info:
        client.topic_stats("algebra", "alice")
    assert SECRET not in str(info.value)


def _token_forms(state: StubPlatform) -> list[dict[str, str]]:
    """The client credentials form each token request sent, in order."""
    return [dict(parse_qsl(call["body"])) for call in state.seen if call["path"] == "/token"]


def _token_client_ids(state: StubPlatform) -> list[str]:
    """The client id each token request sent in its HTTP Basic header, in order (RFC 6749 2.3.1)."""
    ids = []
    for call in state.seen:
        if call["path"] == "/token":
            encoded = str(call["auth"]).removeprefix("Basic ")
            ids.append(unquote_plus(base64.b64decode(encoded).decode("ascii").partition(":")[0]))
    return ids


def test_publish_calls_use_publish_client_id(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.replies[("GET", "/api/v1/courses/pre-algebra/topic-stats")] = (200, {})
    state.replies[("PUT", "/api/v1/courses/pre-algebra/source")] = (202, {"build_id": "b-9"})
    state.replies[("GET", "/api/v1/courses/pre-algebra/build")] = (
        200,
        {"state": "ready", "error": None, "updated_at": "t"},
    )
    state.replies[("DELETE", "/api/v1/courses/pre-algebra")] = (204, None)
    client = _client(_config(base, publish_client_id="publisher"), monkeypatch)
    client.topic_stats("algebra", "alice")
    client.put_source("algebra", "owner-1", {})
    client.get_build("algebra")
    client.delete_course("algebra")
    forms = _token_forms(state)
    scopes = [form["scope"] for form in forms]
    assert list(zip(_token_client_ids(state), scopes, strict=True)) == [
        ("kata-client", "topic-stats:read"),
        ("publisher", "courses:write"),
    ]


def test_publish_calls_fall_back_to_client_id(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.replies[("PUT", "/api/v1/courses/pre-algebra/source")] = (202, {"build_id": "b-9"})
    client = _client(_config(base), monkeypatch)
    client.put_source("algebra", "owner-1", {})
    assert _token_client_ids(state) == ["kata-client"]


def test_learn_client_reuses_one_token_source_per_scope(
    stub_platform: tuple[StubPlatform, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, base = stub_platform
    state.replies[("GET", "/api/v1/courses/pre-algebra/topic-stats")] = (200, {"known": 3})
    monkeypatch.setenv(SECRET_ENV, SECRET)
    cfg = _config(base)
    first = token_sources(cfg)("kata-client", "topic-stats:read")
    assert token_sources(cfg)("kata-client", "topic-stats:read") is first
    client = learn_client(cfg)
    client.topic_stats("algebra", "alice")
    client.topic_stats("algebra", "alice")
    assert len(_token_forms(state)) == 1


def test_with_block_closes_the_shared_http_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    opened: list[httpx.Client] = []
    real_client = httpx.Client

    def recording_client(*args: Any, **kwargs: Any) -> httpx.Client:
        made = real_client(*args, **kwargs)
        opened.append(made)
        return made

    monkeypatch.setattr(httpx, "Client", recording_client)
    with _client(_config("http://learn.example"), monkeypatch):
        assert opened and not opened[0].is_closed
    assert len(opened) == 1
    assert opened[0].is_closed is True
