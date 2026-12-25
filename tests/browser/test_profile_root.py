"""Run-root handling: the dead-run sweep keeps live roots, and SIGTERM removes the root of the run."""

from __future__ import annotations

import os
import select
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

from browser.profile_root import (
    PID_FILE_NAME,
    RUN_ROOT_PREFIX,
    make_run_root,
    sweep_dead_roots,
)

TESTS_DIR = Path(__file__).resolve().parents[1]
CHILD_TIMEOUT_SECONDS = 30


def _own_root_names(base: Path) -> set[str]:
    """Names of the run roots this test process creates under base; other workers' roots are not seen."""
    prefix = f"{RUN_ROOT_PREFIX}{os.getpid()}-"
    return {entry.name for entry in base.iterdir() if entry.name.startswith(prefix)}


def _dead_pid() -> int:
    """The pid of a child process that has already exited, so no live process owns it."""
    child = subprocess.Popen([sys.executable, "-c", "pass"])
    child.wait(timeout=CHILD_TIMEOUT_SECONDS)
    return child.pid


def test_make_run_root_writes_owner_pid_under_base(tmp_path: Path) -> None:
    # Arrange, act
    root = make_run_root(tmp_path)
    try:
        # Assert
        assert root.parent == tmp_path
        assert root.name.startswith(f"{RUN_ROOT_PREFIX}{os.getpid()}-")
        assert (root / PID_FILE_NAME).read_text(encoding="utf-8").strip() == str(os.getpid())
    finally:
        shutil.rmtree(root, ignore_errors=True)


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


def test_sweep_keeps_dir_that_names_no_owner(tmp_path: Path) -> None:
    # Arrange
    unowned = tmp_path / f"{RUN_ROOT_PREFIX}notes"
    unowned.mkdir()
    # Act, assert
    assert sweep_dead_roots(tmp_path) == []
    assert unowned.is_dir()


def test_run_root_lifecycle_leaves_no_temp_entry_behind() -> None:
    # Arrange: the entries of the system temp dir before the run-root lifecycle runs
    base = Path(tempfile.gettempdir())
    before = _own_root_names(base)
    live = make_run_root(base)
    dead = make_run_root(base)
    (dead / PID_FILE_NAME).write_text(f"{_dead_pid()}\n", encoding="utf-8")
    try:
        # Act: sweep the dead root, then remove the live one like the session fixture teardown does
        removed = sweep_dead_roots(base)
        shutil.rmtree(live, ignore_errors=True)
        # Assert: this run's roots are all gone; other runs' roots in the shared temp dir are not counted
        assert dead in removed
        assert _own_root_names(base) == before
    finally:
        shutil.rmtree(live, ignore_errors=True)
        shutil.rmtree(dead, ignore_errors=True)


def test_subprocess_env_home_sigterm_removes_root(tmp_path: Path) -> None:
    # Arrange: a child process that makes a root, installs the SIGTERM cleanup, then waits for a signal
    code = (
        "import signal, sys\n"
        "from pathlib import Path\n"
        "from browser.profile_root import install_sigterm_cleanup, make_run_root\n"
        "root = make_run_root(Path(sys.argv[1]))\n"
        "install_sigterm_cleanup(root)\n"
        "print(root, flush=True)\n"
        "signal.pause()\n"
    )
    base = tmp_path / "runs"
    # The child gets its own HOME inside tmp_path, so nothing it does reaches the real home directory.
    env = {**os.environ, "HOME": str(tmp_path), "PYTHONPATH": str(TESTS_DIR)}
    child = subprocess.Popen(
        [sys.executable, "-c", code, str(base)],
        env=env,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert child.stdout is not None
        ready, _, _ = select.select([child.stdout], [], [], CHILD_TIMEOUT_SECONDS)
        assert ready, f"child printed no root path within {CHILD_TIMEOUT_SECONDS} seconds"
        root = Path(child.stdout.readline().strip())
        assert root.is_dir()
        # Act
        child.send_signal(signal.SIGTERM)
        returncode = child.wait(timeout=CHILD_TIMEOUT_SECONDS)
        # Assert
        assert not root.exists()
        assert returncode == -signal.SIGTERM
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=CHILD_TIMEOUT_SECONDS)
        if child.stdout is not None:
            child.stdout.close()
