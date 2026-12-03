"""Pins the executable bit on the scripts that deploy tooling runs directly.

The auto-deploy timer runs scripts/dev/deploy-web.sh from a fresh copy of the commit, and that
script runs deploy/ship.sh from the copy. Git keeps the mode, so a script committed as 100644
fails there with "Permission denied". The mutation check (git update-index --chmod=-x on one
of them) must turn this file red.
"""

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUN_DIRECTLY = (
    "deploy/ship.sh",
    "scripts/dev/deploy-web.sh",
    "scripts/dev/install-auto-deploy.sh",
)
EXECUTABLE_MODE = "100755"


def _index_mode(path: str) -> str:
    out = subprocess.run(
        ["git", "-C", str(ROOT), "ls-files", "-s", "--", path],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return out.split()[0]


def test_scripts_run_directly_are_executable_in_git() -> None:
    modes = {path: _index_mode(path) for path in RUN_DIRECTLY}
    wrong = {path: mode for path, mode in modes.items() if mode != EXECUTABLE_MODE}
    assert not wrong, f"not mode {EXECUTABLE_MODE} in git: {wrong}"
