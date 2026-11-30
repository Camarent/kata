"""Worker core client with its own client-credentials token: header present, refresh on 401, no static token."""

from __future__ import annotations

import threading

import httpx
import pytest
from fakes.fake_core import FakeCore
from kata_core.config import Config
from kata_core.learn import credentials
from kata_core.learn.credentials import TokenError
from kata_worker.core_client import CoreClient, CoreError, Job
from kata_worker.loop import run_forever
from support.basic_auth import basic_header

SECRET_ENV = "KATA_WORKER_CLIENT_SECRET"
SECRET = "worker-client-secret"
TOKEN_ENDPOINT = "https://idp.example.test/token"


def _cfg(core_url: str) -> Config:
    worker = {
        "core_url": core_url,
        "core_hosts": [],
        "request_timeout_seconds": 5,
        "client_id": "kata-worker",
        "scope": "",
        "resource": "",
        "client_secret_env": SECRET_ENV,
        "client_secret_file": "",
    }
    learn_api = {
        "token_endpoint": TOKEN_ENDPOINT,
        "http_timeout_seconds": 5,
        "token_leeway_seconds": 0,
        "client_secret_env": "KATA_LEARN_API_CLIENT_SECRET",
        "client_secret_file": "",
    }
    return Config(sections={"worker": worker, "learn_api": learn_api})


class _Issuer:
    """Stands in for the OAuth token endpoint: hands out `token` and records each request."""

    def __init__(self, token: str) -> None:
        self.token = token
        self.forms: list[dict[str, str]] = []
        self.authorizations: list[str] = []

    def __call__(
        self, url: str, data: dict[str, str], headers: dict[str, str], timeout: float
    ) -> httpx.Response:
        assert url == TOKEN_ENDPOINT
        self.forms.append(dict(data))
        self.authorizations.append(headers["Authorization"])
        return httpx.Response(200, json={"access_token": self.token, "expires_in": 300})


@pytest.fixture
def issuer(monkeypatch: pytest.MonkeyPatch) -> _Issuer:
    monkeypatch.setenv(SECRET_ENV, SECRET)
    fake = _Issuer(token="")
    monkeypatch.setattr(credentials.httpx, "post", fake)
    return fake


def test_request_carries_bearer_token_from_client_credentials(
    fake_core: FakeCore, issuer: _Issuer
) -> None:
    issuer.token = fake_core.token
    fake_core.enqueue({"id": 7, "payload": "hello"})
    client = CoreClient(_cfg(fake_core.url))

    assert client.next_job() == Job(id=7, payload="hello")

    assert [r.authorization for r in fake_core.requests] == [f"Bearer {fake_core.token}"]
    assert issuer.forms == [{"grant_type": "client_credentials"}]
    assert issuer.authorizations == [basic_header("kata-worker", SECRET)]


def test_token_is_cached_between_requests(fake_core: FakeCore, issuer: _Issuer) -> None:
    issuer.token = fake_core.token
    client = CoreClient(_cfg(fake_core.url))

    client.next_job()
    client.next_job()

    assert len(issuer.forms) == 1
    assert len(fake_core.requests) == 2


def test_401_drops_token_and_retries_once_with_a_fresh_one(
    fake_core: FakeCore, issuer: _Issuer
) -> None:
    issuer.token = fake_core.token
    client = CoreClient(_cfg(fake_core.url))
    client.next_job()

    # The core rotates its accepted token: the cached one is now rejected.
    fake_core.token = "rotated-token"
    issuer.token = "rotated-token"
    assert client.next_job() is None

    # Request 2 used the cached token and got 401; request 3 used the token fetched after the drop.
    assert [r.authorization for r in fake_core.requests] == [
        "Bearer worker-test-token",
        "Bearer worker-test-token",
        "Bearer rotated-token",
    ]
    assert len(issuer.forms) == 2


def test_second_401_after_refresh_raises_core_error(fake_core: FakeCore, issuer: _Issuer) -> None:
    # The endpoint keeps issuing a token the core does not accept: one retry, then the error surfaces.
    issuer.token = "never-accepted"
    client = CoreClient(_cfg(fake_core.url))

    with pytest.raises(CoreError, match="401"):
        client.next_job()

    assert len(issuer.forms) == 2
    assert len(fake_core.requests) == 2


def test_unreachable_token_endpoint_is_core_error_not_a_crash(
    fake_core: FakeCore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(SECRET_ENV, SECRET)

    def unreachable(
        url: str, data: dict[str, str], headers: dict[str, str], timeout: float
    ) -> httpx.Response:
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(credentials.httpx, "post", unreachable)
    client = CoreClient(_cfg(fake_core.url))

    with pytest.raises(CoreError, match="worker token unavailable"):
        client.next_job()
    assert fake_core.requests == []


def test_missing_client_secret_fails_run_forever_at_startup(
    fake_core: FakeCore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(SECRET_ENV, raising=False)
    stop = threading.Event()

    with pytest.raises(TokenError, match="no client secret"):
        run_forever(_cfg(fake_core.url), stop)
    assert fake_core.requests == []
