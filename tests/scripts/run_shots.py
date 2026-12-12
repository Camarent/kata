"""Take every built prototype shot into one folder, then check the folder against the shot plan.

    .venv/bin/python tests/scripts/run_shots.py DIR

Runs pytest -m browser on every tests/browser/test_shots_*.py with KATA_BROWSER_SHOTS_DIR set to DIR in
the child environment, then scripts/dev/shots-report.py DIR. Exits 1 when either step fails, 2 on bad usage.
"""

from __future__ import annotations

import os
import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from tests.browser.shots import SHOTS_DIR_ENV  # noqa: E402 - needs REPO_ROOT on sys.path first

SHOT_TEST_GLOB = "test_shots_*.py"
PYTEST_WORKERS = "4"
SHOTS_REPORT = REPO_ROOT / "scripts" / "dev" / "shots-report.py"


def shot_test_files() -> list[str]:
    """Every shot test file under tests/browser, sorted, as paths relative to REPO_ROOT."""
    return [
        str(path.relative_to(REPO_ROOT))
        for path in sorted((REPO_ROOT / "tests" / "browser").glob(SHOT_TEST_GLOB))
    ]


def main(argv: Sequence[str]) -> int:
    if len(argv) != 1:
        print("usage: run_shots.py DIR", file=sys.stderr)
        return 2
    directory = Path(argv[0]).resolve()
    env = {**os.environ, SHOTS_DIR_ENV: str(directory)}
    pytest_command = [
        sys.executable,
        "-m",
        "pytest",
        "-q",
        "-m",
        "browser",
        "-n",
        PYTEST_WORKERS,
        *shot_test_files(),
    ]
    pytest_code = subprocess.run(pytest_command, cwd=REPO_ROOT, env=env, check=False).returncode
    report_code = subprocess.run(
        [sys.executable, str(SHOTS_REPORT), str(directory)], cwd=REPO_ROOT, check=False
    ).returncode
    return 1 if pytest_code or report_code else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
