"""Per-run root directory for browser profiles and temp dirs, with dead-run cleanup.

Each pytest run creates one root named kata-browser-<pid>-<rand> under a base dir, and writes its
owner pid into the root. A run that ends by SIGTERM removes its root from the signal handler; a run
that is killed harder leaves its root behind, and the next run sweeps roots whose pid is dead. The
pid comes from the pid file, or from the root's name when the file is missing or unreadable.
"""

from __future__ import annotations

import os
import shutil
import signal
import tempfile
from pathlib import Path
from types import FrameType
from typing import Any

RUN_ROOT_PREFIX = "kata-browser-"
PID_FILE_NAME = "owner.pid"


def make_run_root(base: Path) -> Path:
    """Create a kata-browser-<pid>-<rand> dir under base, with this process's pid in its pid file."""
    base.mkdir(parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix=f"{RUN_ROOT_PREFIX}{os.getpid()}-", dir=base))
    (root / PID_FILE_NAME).write_text(f"{os.getpid()}\n", encoding="utf-8")
    return root


def sweep_dead_roots(base: Path) -> list[Path]:
    """Remove the run roots under base whose owner pid is dead; return the removed paths.

    The owner is the pid in the root's pid file, else the pid in its name, so a run that is starting
    and has not written the file yet still counts as live. A dir that names no pid either way is kept.
    """
    removed: list[Path] = []
    if not base.is_dir():
        return removed
    for root in base.iterdir():
        if not root.is_dir() or not root.name.startswith(RUN_ROOT_PREFIX):
            continue
        pid = _owner_pid(root) or _name_pid(root)
        if pid is None or _pid_alive(pid):
            continue
        # Best effort: a root another user owns stays, and the next sweep tries again.
        shutil.rmtree(root, ignore_errors=True)
        removed.append(root)
    return removed


def install_sigterm_cleanup(root: Path) -> Any:
    """Remove root when this process gets SIGTERM, then let the process die by SIGTERM.

    The handler that was installed before this one runs after the removal, when it is a callable, so
    a parent process's SIGTERM handler still runs. Returns the previous SIGTERM handler so the caller
    can restore it. Must run in the main thread.
    """
    previous = signal.getsignal(signal.SIGTERM)

    def _on_sigterm(signum: int, frame: FrameType | None) -> None:
        shutil.rmtree(root, ignore_errors=True)
        if callable(previous):
            previous(signum, frame)
        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        signal.raise_signal(signal.SIGTERM)

    return signal.signal(signal.SIGTERM, _on_sigterm)


def _owner_pid(root: Path) -> int | None:
    """The pid written in root's pid file, or None when the file is missing or not a positive int."""
    try:
        text = (root / PID_FILE_NAME).read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    return _positive_int(text.strip())


def _name_pid(root: Path) -> int | None:
    """The pid in a kata-browser-<pid>-<rand> name, or None when the name holds none."""
    return _positive_int(root.name.removeprefix(RUN_ROOT_PREFIX).partition("-")[0])


def _positive_int(text: str) -> int | None:
    try:
        number = int(text)
    except ValueError:
        return None
    return number if number > 0 else None


def _pid_alive(pid: int) -> bool:
    """Whether a process with this pid exists. EPERM means it exists under another user."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True
