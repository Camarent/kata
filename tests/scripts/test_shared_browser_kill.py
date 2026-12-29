"""A killed pytest run quits the worker's shared browsers: at exit, on SIGTERM and on SIGHUP.

The browsers are fakes: an ExitStack whose callback writes a marker, so no real browser starts.
"""

from __future__ import annotations

import inspect
import os
import select
import signal
import subprocess
import sys
from collections.abc import Iterator
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest
from browser import conftest as browser_conftest
from browser import shared_browser
from browser.shared_browser import _SharedBrowser, _SharedBrowsers, _shared_browsers

TESTS_DIR = Path(__file__).resolve().parents[1]
CHILD_TIMEOUT_SECONDS = 120
READ_CHUNK_BYTES = 4096
CLOSED_MARKER = "closed"


class _Counter:
    """Counts how many times a fake browser stack was closed."""

    def __init__(self) -> None:
        self.closes = 0

    def closed(self) -> None:
        self.closes += 1


def _fake_request(stash: dict[object, object]) -> pytest.FixtureRequest:
    """A FixtureRequest stand-in with only the config.stash and config.add_cleanup that _shared_browsers uses."""
    config = SimpleNamespace(stash=stash, add_cleanup=lambda _cleanup: None)
    return cast(pytest.FixtureRequest, SimpleNamespace(config=config))


def _store_with_fake_browser(counter: _Counter) -> _SharedBrowsers:
    """A store holding one fake browser; the browser's stack counts its close."""
    stack = ExitStack()
    stack.callback(counter.closed)
    shared = _SharedBrowsers()
    shared.by_key[("firefox", "dark")] = _SharedBrowser(stack, None, (800, 600))
    return shared


@pytest.fixture
def restore_signal_handlers() -> Iterator[None]:
    """Put back the SIGTERM and SIGHUP handlers the test replaces."""
    saved = {signum: signal.getsignal(signum) for signum in shared_browser.CLOSE_SIGNALS}
    try:
        yield
    finally:
        for signum, handler in saved.items():
            signal.signal(signum, handler)


def test_close_quits_each_browser_once_and_a_second_close_does_nothing() -> None:
    # Arrange
    counter = _Counter()
    shared = _store_with_fake_browser(counter)
    # Act
    shared.close()
    shared.close()
    # Assert
    assert counter.closes == 1
    assert shared.by_key == {}


def test_atexit_hook_closes_the_shared_browsers_once(
    monkeypatch: pytest.MonkeyPatch,
    restore_signal_handlers: None,
) -> None:
    # Arrange: record the exit hooks instead of registering them with the test process
    registered: list[object] = []
    monkeypatch.setattr(shared_browser.atexit, "register", registered.append)
    counter = _Counter()
    stash: dict[object, object] = {}
    shared = _shared_browsers(_fake_request(stash))
    shared.by_key[("firefox", "dark")] = _SharedBrowser(_fake_stack_for(counter), None, (800, 600))
    # Act: the exit hook runs twice
    exit_hook = registered[-1]
    assert callable(exit_hook)
    exit_hook()
    exit_hook()
    # Assert
    assert counter.closes == 1


def test_run_root_teardown_quits_the_shared_browsers_before_removing_the_root(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    restore_signal_handlers: None,
) -> None:
    # Arrange: a shared browser whose quit records whether its run root is still there
    monkeypatch.setattr(browser_conftest, "RUN_ROOT_BASE", tmp_path)
    monkeypatch.setattr(shared_browser.atexit, "register", lambda _hook: None)
    request = _fake_request({})
    fixture = inspect.unwrap(browser_conftest.browser_run_root)(request)
    root = next(fixture)
    root_present_at_quit: list[bool] = []
    stack = ExitStack()
    stack.callback(lambda: root_present_at_quit.append((root / "owner.pid").is_file()))
    shared = _shared_browsers(request)
    shared.by_key[("firefox", "dark")] = _SharedBrowser(stack, None, (800, 600))
    # Act: the session fixture's teardown
    next(fixture, None)
    # Assert
    assert root_present_at_quit == [True]
    assert not root.exists()


def _fake_stack_for(counter: _Counter) -> ExitStack:
    stack = ExitStack()
    stack.callback(counter.closed)
    return stack


@pytest.mark.parametrize("signum", shared_browser.CLOSE_SIGNALS, ids=["sigterm", "sighup"])
def test_signal_handler_closes_once_then_ends_the_process_by_that_signal(
    signum: int,
    monkeypatch: pytest.MonkeyPatch,
    restore_signal_handlers: None,
) -> None:
    # Arrange: no real exit hook, and raise_signal is recorded instead of killing the test process
    monkeypatch.setattr(shared_browser.atexit, "register", lambda _hook: None)
    raised: list[int] = []
    monkeypatch.setattr(signal, "raise_signal", raised.append)
    counter = _Counter()
    stash: dict[object, object] = {}
    shared = _shared_browsers(_fake_request(stash))
    shared.by_key[("firefox", "dark")] = _SharedBrowser(_fake_stack_for(counter), None, (800, 600))
    handler = signal.getsignal(signum)
    assert callable(handler)
    # Act: the signal arrives twice
    handler(signum, None)
    handler(signum, None)
    # Assert
    assert counter.closes == 1
    assert raised == [signum, signum]


def test_subprocess_env_home_sigterm_closes_shared_browsers(tmp_path: Path) -> None:
    # Arrange: a child that builds the shared store through _shared_browsers, holds one fake browser
    # whose close writes a marker file, then waits for a signal
    marker = tmp_path / "closed.marker"
    code = (
        "import select, signal, sys\n"
        "from contextlib import ExitStack\n"
        "from pathlib import Path\n"
        "from types import SimpleNamespace\n"
        "from browser.shared_browser import _SharedBrowser, _shared_browsers\n"
        "request = SimpleNamespace(config=SimpleNamespace(stash={}, add_cleanup=lambda _c: None))\n"
        "shared = _shared_browsers(request)\n"
        "stack = ExitStack()\n"
        "stack.callback(Path(sys.argv[1]).write_text, 'closed', encoding='utf-8')\n"
        "shared.by_key[('firefox', 'dark')] = _SharedBrowser(stack, None, (800, 600))\n"
        "print('warming', flush=True)\n"
        "print('ready', flush=True)\n"
        "# signal.pause() blocks forever when the signal lands before the call, so poll with a timeout instead\n"
        "while True:\n"
        "    select.select([], [], [], 0.5)\n"
    )
    # The child gets its own HOME inside tmp_path, so nothing it does reaches the real home directory.
    env = {**os.environ, "HOME": str(tmp_path), "PYTHONPATH": str(TESTS_DIR)}
    child = subprocess.Popen(
        [sys.executable, "-c", code, str(marker)],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        ready = _await_ready_line(child)
        if ready:
            child.send_signal(signal.SIGTERM)
        else:
            # The child never reported ready: kill it so the failure shows its stderr.
            child.kill()
        returncode = child.wait(timeout=CHILD_TIMEOUT_SECONDS)
        stderr = child.stderr.read() if child.stderr is not None else ""
        # Assert
        assert ready, f"child printed no ready line; child stderr: {stderr!r}"
        assert marker.exists(), f"no marker; returncode {returncode}, child stderr: {stderr!r}"
        assert marker.read_text(encoding="utf-8") == CLOSED_MARKER, f"child stderr: {stderr!r}"
        assert returncode == -signal.SIGTERM, f"child stderr: {stderr!r}"
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=CHILD_TIMEOUT_SECONDS)
        if child.stdout is not None:
            child.stdout.close()
        if child.stderr is not None:
            child.stderr.close()


def _await_ready_line(child: subprocess.Popen[str]) -> bool:
    """Read the child's stdout lines until one is 'ready'; False at EOF or when no line arrives within CHILD_TIMEOUT_SECONDS."""
    assert child.stdout is not None
    # Read the raw fd: select() cannot see lines that a buffered TextIO has already pulled in.
    fd = child.stdout.fileno()
    pending = b""
    while True:
        readable, _, _ = select.select([fd], [], [], CHILD_TIMEOUT_SECONDS)
        if not readable:
            return False
        chunk = os.read(fd, READ_CHUNK_BYTES)
        if chunk == b"":
            return False
        pending += chunk
        *lines, pending = pending.split(b"\n")
        if any(line.strip() == b"ready" for line in lines):
            return True
