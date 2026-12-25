"""Dead-run sweep of run roots: keeps live roots, removes dead ones, and reads the owner from the pid file or the name.

No browser needed, so the non-browser gate runs these; the browser-side lifecycle tests stay in tests/browser."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from browser.profile_root import (
    PID_FILE_NAME,
    RUN_ROOT_PREFIX,
    make_run_root,
    sweep_dead_roots,
)

CHILD_TIMEOUT_SECONDS = 30


def _dead_pid() -> int:
    """The pid of a child process that has already exited, so no live process owns it."""
    child = subprocess.Popen([sys.executable, "-c", "pass"])
    child.wait(timeout=CHILD_TIMEOUT_SECONDS)
    return child.pid


def test_sweep_removes_dead_root_and_keeps_live_root(tmp_path: Path) -> None:
    # Arrange: one root owned by this live process, one whose pid file names a dead pid
    live = make_run_root(tmp_path)
    dead = make_run_root(tmp_path)
    (dead / PID_FILE_NAME).write_text(f"{_dead_pid()}\n", encoding="utf-8")
    try:
        # Act
        removed = sweep_dead_roots(tmp_path)
        # Assert
        assert removed == [dead]
        assert not dead.exists()
        assert live.is_dir()
    finally:
        shutil.rmtree(live, ignore_errors=True)
        shutil.rmtree(dead, ignore_errors=True)


@pytest.mark.parametrize("pid_text", [None, "", "not-a-pid"], ids=["no-file", "empty", "garbage"])
def test_sweep_without_readable_pid_file_takes_owner_from_name(
    tmp_path: Path, pid_text: str | None
) -> None:
    # Arrange: two roots with no usable pid file, one named for a dead pid and one for a live pid
    dead = tmp_path / f"{RUN_ROOT_PREFIX}{_dead_pid()}-abc"
    live = tmp_path / f"{RUN_ROOT_PREFIX}{os.getpid()}-abc"
    for root in (dead, live):
        root.mkdir()
        if pid_text is not None:
            (root / PID_FILE_NAME).write_text(pid_text, encoding="utf-8")
    # Act
    removed = sweep_dead_roots(tmp_path)
    # Assert
    assert removed == [dead]
    assert live.is_dir()
