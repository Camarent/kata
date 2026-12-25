"""A finished browser run leaves no run root behind, also when it used the shared browsers."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from browser.profile_root import RUN_ROOT_PREFIX
from tests.browser.conftest import RUN_ROOT_BASE

REPO_DIR = Path(__file__).resolve().parents[2]
# A case that starts the worker's shared Firefox.
SHARED_BROWSER_CASE = (
    "tests/browser/test_shared_browser.py::test_reset_clears_extension_storage[firefox]"
)
CHILD_TIMEOUT_SECONDS = 180


def test_run_with_a_shared_browser_leaves_no_run_root() -> None:
    child = subprocess.Popen(
        [sys.executable, "-m", "pytest", SHARED_BROWSER_CASE, "-m", "browser", "-n0", "-q"],
        cwd=REPO_DIR,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    output, _ = child.communicate(timeout=CHILD_TIMEOUT_SECONDS)
    assert child.returncode == 0, output
    assert list(RUN_ROOT_BASE.glob(f"{RUN_ROOT_PREFIX}{child.pid}-*")) == []
