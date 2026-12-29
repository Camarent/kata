"""scripts/dev/check-all.sh: KATA_BROWSER_TIMING_DIR gives each browser job its own timing subdirectory.

Runs a copy of the script in a temp sandbox with a stub qrun that records every step's argument list
as JSON lines (no venv, npm or browser). HOME and the sandbox are temp dirs, removed when each test ends.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "check-all.sh"
TIMING_ENV = "KATA_BROWSER_TIMING_DIR"
RECORD_NAME = "qrun-calls.jsonl"

# Stub for KATA_QRUN: appends the step's argument list to RECORD_NAME in the sandbox, then exits 0.
STUB_QRUN = """import json
import os
import sys

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "qrun-calls.jsonl"), "a") as out:
    out.write(json.dumps(sys.argv[2:]) + "\\n")
"""
STUB_PG = "#!/usr/bin/env bash\nexit 0\n"
# install-browsers.sh: --status succeeds (browsers present), --print-dir prints a path.
STUB_BROWSERS = """#!/usr/bin/env bash
case "$1" in
  --print-dir) echo /nonexistent ;;
  *) exit 0 ;;
esac
"""
STUB_PYTHON = '#!/usr/bin/env bash\necho "Python 3.14.0"\n'


def _sandbox(root: Path) -> None:
    """Copy check-all.sh into ROOT with stub tools, qrun and the dirs the browser mode checks."""
    (root / "scripts" / "dev").mkdir(parents=True)
    (root / "scripts" / "dev" / "check-all.sh").write_text(
        SCRIPT.read_text(encoding="utf-8"), encoding="utf-8"
    )
    for rel, text in (
        ("scripts/dev/pg.sh", STUB_PG),
        ("scripts/dev/install-browsers.sh", STUB_BROWSERS),
        (".venv/bin/python", STUB_PYTHON),
    ):
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text, encoding="utf-8")
        (root / rel).chmod(0o755)
    (root / "qrun.py").write_text(STUB_QRUN, encoding="utf-8")
    for rel in (
        "extension/node_modules",
        "extension/dist",
        "editor/node_modules",
        "extension/tools-js/node_modules",
    ):
        (root / rel).mkdir(parents=True)


def _run_mode(
    root: Path,
    mode: str,
    *,
    timing_dir: Path | None = None,
    cores: int | None = None,
) -> tuple[subprocess.CompletedProcess[str], list[list[str]]]:
    """Run check-all.sh MODE in ROOT with HOME in ROOT; return the result and the recorded steps.

    CORES, when given, puts a stub nproc that prints it first on PATH.
    """
    env = dict(
        os.environ, KATA_QRUN=str(root / "qrun.py"), TMPDIR=str(root), HOME=str(root / "home")
    )
    env.pop(TIMING_ENV, None)
    env.pop("PYTEST_ADDOPTS", None)
    if timing_dir is not None:
        env[TIMING_ENV] = str(timing_dir)
    if cores is not None:
        bin_dir = root / "bin"
        bin_dir.mkdir()
        (bin_dir / "nproc").write_text(f"#!/usr/bin/env bash\necho {cores}\n", encoding="utf-8")
        (bin_dir / "nproc").chmod(0o755)
        env["PATH"] = f"{bin_dir}{os.pathsep}{env['PATH']}"
    result = subprocess.run(
        ["bash", str(root / "scripts" / "dev" / "check-all.sh"), mode],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
        env=env,
    )
    calls_file = root / RECORD_NAME
    calls = [json.loads(line) for line in calls_file.read_text(encoding="utf-8").splitlines()]
    return result, calls


def _run_browser(
    root: Path, timing_dir: Path | None
) -> tuple[subprocess.CompletedProcess[str], list[list[str]]]:
    """Run check-all.sh --browser in ROOT with HOME in ROOT; return the result and the recorded steps."""
    return _run_mode(root, "--browser", timing_dir=timing_dir)


def _pytest_steps(calls: list[list[str]]) -> list[list[str]]:
    return [call for call in calls if "pytest" in call]


def _py_pytest_call(cores: int) -> list[str]:
    """Run check-all.sh --py on a stub nproc of CORES; return the one recorded pytest step."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result, calls = _run_mode(root, "--py", cores=cores)
    assert result.returncode == 0, result.stdout + result.stderr
    steps = _pytest_steps(calls)
    assert len(steps) == 1, steps
    return steps[0]


def _maxprocesses(call: list[str]) -> str:
    """Return the value after --maxprocesses; the flag must follow -n auto."""
    index = call.index("--maxprocesses")
    assert call[index - 2 : index] == ["-n", "auto"], call
    return call[index + 1]


def test_timing_dir_gives_each_browser_job_its_own_subdirectory_with_junit_and_durations() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        timing = root / "timing-out"
        result, calls = _run_browser(root, timing)
    assert result.returncode == 0, result.stdout + result.stderr
    steps = _pytest_steps(calls)
    firefox = [call for call in steps if "browser and firefox" in call]
    chrome = [call for call in steps if "browser and chrome" in call]
    assert len(firefox) == 1 and len(chrome) == 1, steps
    firefox_dir = timing / "browser_firefox"
    chrome_dir = timing / "browser_chrome"
    assert f"{TIMING_ENV}={firefox_dir}" in firefox[0]
    assert f"--junitxml={firefox_dir / 'junit.xml'}" in firefox[0]
    assert "--durations=0" in firefox[0]
    assert f"{TIMING_ENV}={chrome_dir}" in chrome[0]
    assert f"--junitxml={chrome_dir / 'junit.xml'}" in chrome[0]
    # The chrome directory sits beside the firefox one, never inside it.
    assert not any(str(chrome_dir) in arg and str(firefox_dir) in arg for arg in chrome[0])


def test_without_timing_dir_the_pytest_step_keeps_its_plain_arguments() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result, calls = _run_browser(root, None)
    assert result.returncode == 0, result.stdout + result.stderr
    steps = _pytest_steps(calls)
    assert steps, calls
    for call in steps:
        assert not any(arg.startswith("--junitxml") for arg in call), call
        assert "--durations=0" not in call
        assert not any(arg.startswith(f"{TIMING_ENV}=") for arg in call)
    firefox = [call for call in steps if "browser and firefox" in call]
    assert firefox[0][-4:] == ["-n", "auto", "--maxprocesses", "2"], firefox[0]


def test_pytest_worker_cap_leaves_the_browser_jobs_room_on_eight_cores() -> None:
    assert _maxprocesses(_py_pytest_call(8)) == "6"


def test_pytest_worker_cap_never_drops_below_one_worker_on_two_cores() -> None:
    assert _maxprocesses(_py_pytest_call(2)) == "1"
