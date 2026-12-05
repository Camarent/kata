"""Worker core client relay presence: a core outage raises CoreError from the checked call only.

The plain relay_presence answers False on any CoreError; relay_presence_checked lets the caller
tell an unreachable or failing core from an add-on that is not polling.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

import pytest
from fakes.fake_token import StaticToken
from kata_core.config import Config
from kata_worker.core_client import CoreClient, CoreError

REFUSED_CORE_URL = "http://127.0.0.1:1"
TOKEN = "worker-test-token"


class StubCore:
    """A loopback core answering every GET with the status and body the test sets."""

    def __init__(self) -> None:
        self.url = ""
        self.status = 200
        self.body = b""


@pytest.fixture
def stub_core() -> Iterator[StubCore]:
    stub = StubCore()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            pass

        def do_GET(self) -> None:
            self.send_response(stub.status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(stub.body)))
            self.end_headers()
            self.wfile.write(stub.body)

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        stub.url = f"http://127.0.0.1:{server.server_address[1]}"
        yield stub
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def _client(core_url: str) -> CoreClient:
    cfg = Config(
        sections={
            "worker": {
                "core_url": core_url,
                "core_hosts": [],
                "request_timeout_seconds": 5,
                "poll_interval_seconds": 1,
            }
        }
    )
    return CoreClient(cfg, token_source=StaticToken(TOKEN))


def test_relay_presence_is_false_when_the_core_is_unreachable() -> None:
    assert _client(REFUSED_CORE_URL).relay_presence(user_id=3) is False


def test_relay_presence_checked_raises_when_the_core_is_unreachable() -> None:
    with pytest.raises(CoreError, match="unreachable"):
        _client(REFUSED_CORE_URL).relay_presence_checked(user_id=3)


def test_relay_presence_checked_is_true_when_the_add_on_polled_recently(
    stub_core: StubCore,
) -> None:
    stub_core.body = b'{"polled_recently": true}'

    assert _client(stub_core.url).relay_presence_checked(user_id=3) is True


def test_relay_presence_checked_raises_on_a_refused_status(stub_core: StubCore) -> None:
    stub_core.status = 500
    stub_core.body = b'{"detail": "boom"}'

    with pytest.raises(CoreError, match="500"):
        _client(stub_core.url).relay_presence_checked(user_id=3)


def test_relay_presence_checked_raises_on_an_unreadable_body(stub_core: StubCore) -> None:
    stub_core.body = b"not json"

    with pytest.raises(CoreError, match="unreadable"):
        _client(stub_core.url).relay_presence_checked(user_id=3)
