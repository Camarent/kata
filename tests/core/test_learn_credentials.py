"""TokenSource: client-credentials fetch, cache, discovery, secret loading (fake endpoint on loopback)."""

from __future__ import annotations

import base64
import json
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote_plus

import pytest
from kata_core.config import Config
from kata_core.learn.credentials import (
    TokenError,
    TokenSource,
    checked_endpoint,
    load_client_secret,
)

SECRET = "s3cret-value-xyz"
ENV_NAME = "KATA_TEST_LEARN_SECRET"


@dataclass
class FakeIdp:
    base: str = ""
    token_status: int = 200
    token_body: dict[str, Any] = field(
        default_factory=lambda: {"access_token": "tok-1", "expires_in": 100}
    )
    discovery_body: dict[str, Any] | None = None
    token_forms: list[dict[str, list[str]]] = field(default_factory=list)
    token_auth: list[str | None] = field(default_factory=list)
    discovery_hits: int = 0


def basic_pair(authorization: str | None) -> tuple[str, str]:
    """Decode an HTTP Basic header into (client id, secret), undoing the form encoding (RFC 6749 2.3.1)."""
    assert authorization is not None and authorization.startswith("Basic ")
    user, _, password = (
        base64.b64decode(authorization[len("Basic ") :]).decode("ascii").partition(":")
    )
    return unquote_plus(user), unquote_plus(password)


@pytest.fixture
def idp() -> Iterator[FakeIdp]:
    state = FakeIdp()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            return

        def do_GET(self) -> None:
            if self.path != "/.well-known/openid-configuration":
                self.send_error(404)
                return
            state.discovery_hits += 1
            body = state.discovery_body or {"token_endpoint": state.base + "/token"}
            self._send(200, body)

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            form = parse_qs(self.rfile.read(length).decode("utf-8"), keep_blank_values=True)
            if self.path != "/token":
                self.send_error(404)
                return
            state.token_forms.append(form)
            state.token_auth.append(self.headers.get("Authorization"))
            self._send(state.token_status, state.token_body)

        def _send(self, status: int, body: dict[str, Any]) -> None:
            raw = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    state.base = f"http://127.0.0.1:{server.server_address[1]}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield state
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def make_cfg(
    *,
    token_endpoint: str = "",
    issuer: str = "",
    secret_env: str = ENV_NAME,
    secret_file: str = "",
) -> Config:
    learn_api = {
        "token_endpoint": token_endpoint,
        "token_leeway_seconds": 60,
        "http_timeout_seconds": 5,
        "client_secret_env": secret_env,
        "client_secret_file": secret_file,
    }
    return Config(sections={"learn_api": learn_api, "oidc": {"issuer": issuer}})


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def secret_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_NAME, SECRET)


def test_fetches_token_with_basic_auth_and_form(idp: FakeIdp, secret_env: None) -> None:
    source = TokenSource(
        make_cfg(token_endpoint=idp.base + "/token"),
        "client-a",
        "topic-stats:read",
        "https://learn.invalid/api",
        audience="learn-api",
        clock=Clock(),
    )
    assert source.get() == "tok-1"
    assert basic_pair(idp.token_auth[0]) == ("client-a", SECRET)
    form = idp.token_forms[0]
    assert form["grant_type"] == ["client_credentials"]
    assert form["scope"] == ["topic-stats:read"]
    assert form["audience"] == ["learn-api"]
    assert form["resource"] == ["https://learn.invalid/api"]
    assert "client_id" not in form
    assert "client_secret" not in form


def test_empty_scope_audience_resource_are_left_out(idp: FakeIdp, secret_env: None) -> None:
    source = TokenSource(make_cfg(token_endpoint=idp.base + "/token"), "c", "", "", clock=Clock())
    assert source.get() == "tok-1"
    form = idp.token_forms[0]
    assert form == {"grant_type": ["client_credentials"]}
    assert basic_pair(idp.token_auth[0]) == ("c", SECRET)


def test_basic_auth_form_encodes_id_and_secret(
    idp: FakeIdp, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(ENV_NAME, "a b:c/d")
    source = TokenSource(
        make_cfg(token_endpoint=idp.base + "/token"), "id:x y", "", "", clock=Clock()
    )
    assert source.get() == "tok-1"
    assert basic_pair(idp.token_auth[0]) == ("id:x y", "a b:c/d")
    assert idp.token_auth[0] == "Basic " + base64.b64encode(b"id%3Ax+y:a+b%3Ac%2Fd").decode("ascii")


def test_cache_hit_does_not_post_again(idp: FakeIdp, secret_env: None) -> None:
    clock = Clock()
    source = TokenSource(make_cfg(token_endpoint=idp.base + "/token"), "c", "", "", clock=clock)
    assert source.get() == "tok-1"
    clock.now = 10.0
    assert source.get() == "tok-1"
    assert len(idp.token_forms) == 1


def test_refresh_near_expiry_uses_leeway(idp: FakeIdp, secret_env: None) -> None:
    clock = Clock()
    source = TokenSource(make_cfg(token_endpoint=idp.base + "/token"), "c", "", "", clock=clock)
    assert source.get() == "tok-1"
    # expires_in 100 minus leeway 60: cached until t=40.
    clock.now = 39.0
    assert source.get() == "tok-1"
    assert len(idp.token_forms) == 1
    idp.token_body = {"access_token": "tok-2", "expires_in": 100}
    clock.now = 40.0
    assert source.get() == "tok-2"
    assert len(idp.token_forms) == 2
    assert "scope" not in idp.token_forms[1]
    assert "resource" not in idp.token_forms[1]


def test_discovery_supplies_token_endpoint(idp: FakeIdp, secret_env: None) -> None:
    source = TokenSource(make_cfg(issuer=idp.base + "/"), "c", "", "", clock=Clock())
    assert source.get() == "tok-1"
    assert idp.discovery_hits == 1
    assert len(idp.token_forms) == 1


def test_configured_token_endpoint_beats_discovery(idp: FakeIdp, secret_env: None) -> None:
    cfg = make_cfg(token_endpoint=idp.base + "/token", issuer=idp.base + "/")
    source = TokenSource(cfg, "c", "", "", clock=Clock())
    assert source.get() == "tok-1"
    assert idp.discovery_hits == 0
    assert len(idp.token_forms) == 1


def test_discovery_without_issuer_raises(idp: FakeIdp, secret_env: None) -> None:
    source = TokenSource(make_cfg(), "c", "", "", clock=Clock())
    with pytest.raises(TokenError, match="oidc.issuer"):
        source.get()


@pytest.mark.parametrize(
    "url",
    [
        "http://idp.example/token",
        "ftp://idp.example/token",
        "file:///etc/passwd",
        "https://user:pw@idp.example/token",
        "https:///token",
        "http://[bad",
        "/token",
        "",
    ],
)
def test_checked_endpoint_rejects_unsafe_urls(url: str) -> None:
    with pytest.raises(TokenError, match="token endpoint"):
        checked_endpoint(url)


@pytest.mark.parametrize(
    "url", ["https://idp.example/token", "http://127.0.0.1:9/token", "http://localhost/token"]
)
def test_checked_endpoint_accepts_https_and_loopback_http(url: str) -> None:
    assert checked_endpoint(url) == url


def test_unsafe_discovered_endpoint_is_not_requested(idp: FakeIdp, secret_env: None) -> None:
    idp.discovery_body = {"token_endpoint": "ftp://127.0.0.1/token"}
    source = TokenSource(make_cfg(issuer=idp.base), "c", "", "", clock=Clock())
    with pytest.raises(TokenError, match="https"):
        source.get()


def test_discovered_endpoint_on_another_host_is_not_requested(
    idp: FakeIdp, secret_env: None
) -> None:
    idp.discovery_body = {"token_endpoint": "https://evil.example/token"}
    source = TokenSource(make_cfg(issuer=idp.base), "c", "", "", clock=Clock())
    with pytest.raises(TokenError, match="another host"):
        source.get()
    assert idp.token_forms == []


def test_insecure_issuer_is_not_fetched(secret_env: None) -> None:
    # No server runs: an http issuer on a non-loopback host must fail before any request.
    source = TokenSource(make_cfg(issuer="http://idp.example"), "c", "", "", clock=Clock())
    with pytest.raises(TokenError, match="oidc.issuer must use https"):
        source.get()


def test_missing_secret_names_key_not_value(idp: FakeIdp, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(ENV_NAME, raising=False)
    source = TokenSource(make_cfg(token_endpoint=idp.base + "/token"), "c", "", "", clock=Clock())
    with pytest.raises(TokenError) as info:
        source.get()
    message = str(info.value)
    assert "learn_api.client_secret_env" in message
    assert "learn_api.client_secret_file" in message
    assert idp.token_forms == []


def test_secret_read_from_file_when_env_unset(
    idp: FakeIdp, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(ENV_NAME, raising=False)
    secret_file = tmp_path / "secret"
    secret_file.write_text(SECRET + "\n", encoding="utf-8")
    cfg = make_cfg(token_endpoint=idp.base + "/token", secret_file=str(secret_file))
    assert load_client_secret(cfg) == SECRET
    source = TokenSource(cfg, "c", "", "", clock=Clock())
    assert source.get() == "tok-1"
    assert basic_pair(idp.token_auth[0]) == ("c", SECRET)


def test_unreadable_secret_file_names_key_not_path_value(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(ENV_NAME, raising=False)
    cfg = make_cfg(token_endpoint="http://127.0.0.1:1/token", secret_file=str(tmp_path / "absent"))
    with pytest.raises(TokenError, match="learn_api.client_secret_file"):
        load_client_secret(cfg)


def test_upstream_401_raises_without_token_or_secret(idp: FakeIdp, secret_env: None) -> None:
    idp.token_status = 401
    idp.token_body = {"error": "invalid_client"}
    source = TokenSource(make_cfg(token_endpoint=idp.base + "/token"), "c", "", "", clock=Clock())
    with pytest.raises(TokenError) as info:
        source.get()
    message = str(info.value)
    assert "HTTP 401" in message
    assert SECRET not in message
    assert "tok-1" not in message


def test_response_without_access_token_raises(idp: FakeIdp, secret_env: None) -> None:
    idp.token_body = {"expires_in": 100}
    source = TokenSource(make_cfg(token_endpoint=idp.base + "/token"), "c", "", "", clock=Clock())
    with pytest.raises(TokenError, match="access_token"):
        source.get()
