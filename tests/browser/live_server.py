"""Starts a uvicorn server on a daemon thread for the browser and e2e fixtures, and names why it did not start.

`serve` yields the base URL once the server reports started. A start that fails says which way it failed:
the server thread died (with its exception, which uvicorn raises as SystemExit on a startup error) or the
deadline passed with the thread alive (with the load average and the thread's current stack).
"""

from __future__ import annotations

import os
import sys
import threading
import time
import traceback
from collections.abc import Generator, Sequence
from contextlib import contextmanager
from typing import Any, Protocol

import pytest

START_TIMEOUT_SECONDS = 10.0
JOIN_TIMEOUT_SECONDS = 10.0
POLL_SECONDS = 0.01
LOOPBACK_HOST = "127.0.0.1"


class Server(Protocol):
    """The part of uvicorn.Server the starter uses; a fake can stand in for it."""

    started: bool
    servers: Sequence[Any]

    @property
    def should_exit(self) -> bool: ...

    @should_exit.setter
    def should_exit(self, value: bool) -> None: ...

    def run(self) -> None: ...


def _run_capturing(server: Server, outcome: list[BaseException]) -> None:
    """Run the server; keep whatever it raises in `outcome`.

    threading drops an uncaught SystemExit without a trace, and uvicorn exits with SystemExit when startup fails.
    """
    try:
        server.run()
    except BaseException as exc:  # noqa: BLE001 - SystemExit from uvicorn must reach the caller, not vanish in the thread
        outcome.append(exc)


def _died_message(name: str, elapsed: float, outcome: list[BaseException]) -> str:
    cause = repr(outcome[0]) if outcome else "no exception recorded"
    return f"{name} thread died {elapsed:.1f}s after start, before it reported started: {cause}"


def _deadline_message(name: str, timeout: float, elapsed: float, thread_stack: str) -> str:
    load = ", ".join(f"{value:.2f}" for value in os.getloadavg())
    return (
        f"{name} did not start: the {timeout:.1f}s deadline passed after {elapsed:.1f}s with the server thread alive; "
        f"load average {load}; server thread stack:\n{thread_stack}"
    )


def _thread_stack(thread: threading.Thread) -> str:
    frame = sys._current_frames().get(thread.ident) if thread.ident is not None else None
    if frame is None:
        return "(no frame for the server thread)"
    return "".join(traceback.format_stack(frame))


@contextmanager
def serve(
    server: Server, name: str, start_timeout: float = START_TIMEOUT_SECONDS
) -> Generator[str, None, None]:
    """Run `server` on a daemon thread named `name`; yield its base URL; stop and join it at exit.

    Raises pytest.fail when the thread dies before it started or the deadline passes first. The server is
    asked to exit and the thread joined in every case, so no thread outlives the context.
    """
    outcome: list[BaseException] = []
    thread = threading.Thread(target=_run_capturing, args=(server, outcome), name=name, daemon=True)
    begun = time.monotonic()
    thread.start()
    try:
        deadline = begun + start_timeout
        while not server.started:
            elapsed = time.monotonic() - begun
            if not thread.is_alive():
                pytest.fail(_died_message(name, elapsed, outcome), pytrace=False)
            if time.monotonic() > deadline:
                stack = _thread_stack(thread)
                pytest.fail(_deadline_message(name, start_timeout, elapsed, stack), pytrace=False)
            time.sleep(POLL_SECONDS)
        port = server.servers[0].sockets[0].getsockname()[1]
        yield f"http://{LOOPBACK_HOST}:{port}"
    finally:
        server.should_exit = True
        thread.join(JOIN_TIMEOUT_SECONDS)
        if thread.is_alive():
            pytest.fail(
                f"{name} thread did not stop within {JOIN_TIMEOUT_SECONDS:.1f}s", pytrace=False
            )
