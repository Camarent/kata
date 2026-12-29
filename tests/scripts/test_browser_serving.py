"""tests/browser/serving.py: the server answers inside the block, polls at SERVE_POLL_SECONDS, and stops after it.

No browser runs: the server is a loopback ThreadingHTTPServer with a one-line handler.
"""

from __future__ import annotations

import socket
import threading
import urllib.request
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from browser.serving import SERVE_POLL_SECONDS, serving

LOOPBACK = "127.0.0.1"
BODY = b"served"
TIMEOUT_SECONDS = 5


class _OneLineHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.send_header("Content-Length", str(len(BODY)))
        self.end_headers()
        self.wfile.write(BODY)

    def log_message(self, format: str, *args: Any) -> None:
        return


class _RecordingServer(ThreadingHTTPServer):
    """Records the poll interval and the thread serve_forever ran in."""

    def __init__(self) -> None:
        super().__init__((LOOPBACK, 0), _OneLineHandler)
        self.polls: list[float] = []
        self.serving_threads: list[threading.Thread] = []

    def serve_forever(self, poll_interval: float = 0.5) -> None:
        self.polls.append(poll_interval)
        self.serving_threads.append(threading.current_thread())
        super().serve_forever(poll_interval)


@pytest.fixture
def recording_server() -> Iterator[_RecordingServer]:
    server = _RecordingServer()
    yield server
    server.server_close()


def _url(server: ThreadingHTTPServer) -> str:
    return f"http://{LOOPBACK}:{server.server_address[1]}/"


def _port_refuses(server: ThreadingHTTPServer) -> bool:
    address = (LOOPBACK, server.server_address[1])
    try:
        socket.create_connection(address, timeout=TIMEOUT_SECONDS).close()
    except ConnectionRefusedError:
        return True
    return False


def test_serves_a_request_inside_the_block(recording_server: _RecordingServer) -> None:
    with serving(recording_server):
        body = urllib.request.urlopen(_url(recording_server), timeout=TIMEOUT_SECONDS).read()

    assert body == BODY


def test_polls_at_the_serve_poll_seconds_interval(recording_server: _RecordingServer) -> None:
    with serving(recording_server):
        urllib.request.urlopen(_url(recording_server), timeout=TIMEOUT_SECONDS).read()

    assert recording_server.polls == [SERVE_POLL_SECONDS]
    assert SERVE_POLL_SECONDS == 0.02


def test_stops_thread_and_port_after_the_block(recording_server: _RecordingServer) -> None:
    with serving(recording_server):
        urllib.request.urlopen(_url(recording_server), timeout=TIMEOUT_SECONDS).read()

    (serving_thread,) = recording_server.serving_threads
    assert not serving_thread.is_alive()
    assert _port_refuses(recording_server)


def test_stops_thread_and_port_when_the_block_raises(recording_server: _RecordingServer) -> None:
    with pytest.raises(RuntimeError, match="case failed"):
        with serving(recording_server):
            raise RuntimeError("case failed")

    (serving_thread,) = recording_server.serving_threads
    assert not serving_thread.is_alive()
    assert _port_refuses(recording_server)
