"""The shared live-server starter: success, a thread that dies before start, and a deadline with the thread alive.

A fake stands in for uvicorn.Server (the boundary), so no socket or core app is needed. The real server is
covered by the live_core fixture in tests/e2e/test_fixtures.py.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from typing import Any

import pytest
from browser.live_server import serve

FAKE_NAME = "test-live-server"
FAKE_PORT = 45678
WAIT_SECONDS = 10.0
SMALL_START_TIMEOUT_SECONDS = 0.05


@dataclass
class _Socket:
    def getsockname(self) -> tuple[str, int]:
        return ("127.0.0.1", FAKE_PORT)


@dataclass
class _Listener:
    sockets: list[_Socket] = field(default_factory=lambda: [_Socket()])


class _FakeServer:
    """A uvicorn.Server stand-in.

    `run` raises `run_raises` when given; otherwise it reports started when `starts` is set, then blocks
    until `should_exit` is set, as uvicorn's serve loop does.
    """

    def __init__(self, *, starts: bool, run_raises: BaseException | None = None) -> None:
        self.started = False
        self.servers: Sequence[Any] = []
        self._starts = starts
        self._run_raises = run_raises
        self._released = threading.Event()
        self._should_exit = False
        self.entered = threading.Event()

    @property
    def should_exit(self) -> bool:
        return self._should_exit

    @should_exit.setter
    def should_exit(self, value: bool) -> None:
        self._should_exit = value
        if value:
            self._released.set()

    def run(self) -> None:
        self.entered.set()
        if self._run_raises is not None:
            raise self._run_raises
        if self._starts:
            self.servers = [_Listener()]
            self.started = True
        self._released.wait(WAIT_SECONDS)


def _server_threads() -> list[str]:
    return [thread.name for thread in threading.enumerate() if thread.name == FAKE_NAME]


@pytest.fixture
def no_fake_threads() -> Iterator[None]:
    yield
    assert _server_threads() == [], "the server thread outlived its context"


def test_success_yields_the_url_and_leaves_no_thread(no_fake_threads: None) -> None:
    server = _FakeServer(starts=True)
    with serve(server, FAKE_NAME) as url:
        assert url == f"http://127.0.0.1:{FAKE_PORT}"
        assert server.entered.wait(WAIT_SECONDS)
    assert server.should_exit is True
    assert _server_threads() == []


def test_thread_dying_before_start_names_the_exception(no_fake_threads: None) -> None:
    # uvicorn exits with SystemExit when startup fails; threading would drop it silently without the capture.
    server = _FakeServer(starts=False, run_raises=SystemExit(1))
    with pytest.raises(
        pytest.fail.Exception, match=r"test-live-server thread died .*SystemExit\(1\)"
    ):
        with serve(server, FAKE_NAME):
            pytest.fail("the body must not run")  # pragma: no cover - the start must fail first


def test_startup_error_log_reaches_the_captured_log(
    no_fake_threads: None, caplog: pytest.LogCaptureFixture
) -> None:
    class _LoggingFake(_FakeServer):
        def run(self) -> None:
            logging.getLogger("uvicorn.error").error("Application startup failed. Exiting.")
            raise SystemExit(1)

    server = _LoggingFake(starts=False)
    with pytest.raises(pytest.fail.Exception, match="died"):
        with serve(server, FAKE_NAME):
            pass  # pragma: no cover - the start must fail first
    assert "Application startup failed. Exiting." in caplog.text


def test_deadline_with_thread_alive_gives_stack_and_load(no_fake_threads: None) -> None:
    server = _FakeServer(starts=False)
    try:
        with pytest.raises(pytest.fail.Exception) as info:
            with serve(server, FAKE_NAME, start_timeout=SMALL_START_TIMEOUT_SECONDS):
                pass  # pragma: no cover - the start must fail first
    finally:
        server.should_exit = True
    message = str(info.value)
    assert "deadline passed" in message
    assert "load average" in message
    assert "server thread stack:" in message
    assert _server_threads() == []
