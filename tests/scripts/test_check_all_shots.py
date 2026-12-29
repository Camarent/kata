"""scripts/dev/check-all.sh: screenshot tests run only when a UI file changed, and their pictures get a folder.

Runs of a copy of the script in a temp sandbox: a stub selector (scripts/dev/ui_changed.py) that exits
with a chosen code, a stub browser installer that reports browsers present, and a recording qrun stub
that logs the argv and the KATA_BROWSER_SHOTS_DIR of every step. No venv, npm or Postgres. The sandbox,
its git repo and its HOME are removed when each test ends.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "check-all.sh"

SKIP_LINE = "check-all: screenshot tests not selected: no UI change"
# The selector stub: --shots-dir prints the STUB_SHOTS_DIR folder; --review-dir writes REVIEW.txt and
# exits with STUB_SELECTOR_EXIT (0 runs the shots, 10 skips them, 1 and 2 are a crash).
STUB_SELECTOR = """import os
import sys
from pathlib import Path

if "--shots-dir" in sys.argv:
    print(os.environ["STUB_SHOTS_DIR"])
    sys.exit(0)
folder = Path(sys.argv[sys.argv.index("--review-dir") + 1])
folder.mkdir(parents=True, exist_ok=True)
(folder / "REVIEW.txt").write_text("scope: changed\\n", encoding="utf-8")
sys.exit(int(os.environ["STUB_SELECTOR_EXIT"]))
"""
# The qrun stub: each step is logged as one JSON line (its argv and the shots folder it saw) and not run.
STUB_QRUN = """import json
import os
import sys

with open(os.environ["STUB_LOG"], "a", encoding="utf-8") as log:
    step = {
        "argv": sys.argv[2:],
        "shots": os.environ.get("KATA_BROWSER_SHOTS_DIR", ""),
        "pytest_addopts": os.environ.get("PYTEST_ADDOPTS", ""),
    }
    log.write(json.dumps(step) + "\\n")
"""
STUB_PG = "#!/usr/bin/env bash\nexit 0\n"
# install-browsers.sh reports browsers present, so the firefox and chrome jobs both run.
STUB_BROWSERS = "#!/usr/bin/env bash\nexit 0\n"
# A venv on the 3.14 pin: setup_python keeps it, so no uv venv call runs in the sandbox.
STUB_VENV_PYTHON = '#!/usr/bin/env bash\necho "Python 3.14.0"\n'
GIT_IDENTITY = ("-c", "user.name=check-all", "-c", "user.email=check-all@example.invalid")


def _env(root: Path) -> dict[str, str]:
    """The environment of every run: HOME, XDG_STATE_HOME and TMPDIR live in the sandbox root."""
    env = dict(os.environ, HOME=str(root / "home"), XDG_STATE_HOME=str(root / "state"))
    env["TMPDIR"] = str(root)
    env.pop("KATA_BROWSER_SHOTS_DIR", None)
    env.pop("KATA_BROWSER_TIMING_DIR", None)
    env.pop("PYTEST_ADDOPTS", None)
    env.pop("STUB_FAIL", None)
    return env


def _git(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=root,
        env=_env(root),
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )


def _sandbox(root: Path, selector: bool = True) -> None:
    """Copy check-all.sh into ROOT with stubs, the dirs it checks and a git repo with one commit."""
    (root / "home").mkdir()
    (root / "scripts" / "dev").mkdir(parents=True)
    (root / "scripts" / "dev" / "check-all.sh").write_text(
        SCRIPT.read_text(encoding="utf-8"), encoding="utf-8"
    )
    if selector:
        (root / "scripts" / "dev" / "ui_changed.py").write_text(STUB_SELECTOR, encoding="utf-8")
    for rel, text in (
        ("scripts/dev/pg.sh", STUB_PG),
        ("scripts/dev/install-browsers.sh", STUB_BROWSERS),
        (".venv/bin/python", STUB_VENV_PYTHON),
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
    _git(root, "init", "-q")
    _git(root, *GIT_IDENTITY, "commit", "-q", "--allow-empty", "-m", "init")


def _head(root: Path) -> str:
    return _git(root, "rev-parse", "--short", "HEAD").stdout.strip()


def _run(
    root: Path,
    mode: str | None,
    selector_exit: int = 0,
    caller_dir: Path | None = None,
) -> tuple[subprocess.CompletedProcess[str], list[dict[str, Any]]]:
    """Run check-all.sh in MODE (None: full) and return the result and the logged qrun steps."""
    log = root / "steps.jsonl"
    env = _env(root)
    env.update(
        KATA_QRUN=str(root / "qrun.py"),
        STUB_LOG=str(log),
        STUB_SHOTS_DIR=str(root / "shots"),
        STUB_SELECTOR_EXIT=str(selector_exit),
    )
    if caller_dir is not None:
        env["KATA_BROWSER_SHOTS_DIR"] = str(caller_dir)
    result = subprocess.run(
        ["bash", str(root / "scripts" / "dev" / "check-all.sh"), *([mode] if mode else [])],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
        env=env,
    )
    steps = (
        [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
        if log.exists()
        else []
    )
    return result, steps


def _browser_exprs(steps: list[dict[str, Any]]) -> list[str]:
    """The -m expression of every browser pytest step, in run order."""
    exprs = []
    for step in steps:
        argv = step["argv"]
        if "tests/browser" in argv:
            exprs.append(argv[argv.index("-m", 2) + 1])
    return exprs


def _browser_shots(steps: list[dict[str, Any]]) -> set[str]:
    """The KATA_BROWSER_SHOTS_DIR value each browser pytest step saw."""
    return {step["shots"] for step in steps if "tests/browser" in step["argv"]}


@pytest.mark.parametrize("mode", ["--browser", None], ids=["browser", "full"])
def test_no_ui_change_skips_shots_in_full_and_browser(mode: str | None) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result, steps = _run(root, mode, selector_exit=10)
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.count(SKIP_LINE) == 1, result.stdout
    assert sorted(_browser_exprs(steps)) == [
        "browser and chrome and not shots",
        "browser and firefox and not shots",
    ]
    assert _browser_shots(steps) == {""}


@pytest.mark.parametrize("mode", ["--browser", None], ids=["browser", "full"])
def test_ui_change_runs_shots_into_folder_with_review(mode: str | None) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result, steps = _run(root, mode, selector_exit=0)
        folder = root / "shots" / _head(root)
        review = (folder / "REVIEW.txt").read_text(encoding="utf-8")
    assert result.returncode == 0, result.stdout + result.stderr
    assert (
        f"check-all: screenshot tests run: pictures to {folder} (scope: changed)" in result.stdout
    )
    assert sorted(_browser_exprs(steps)) == ["browser and chrome", "browser and firefox"]
    assert _browser_shots(steps) == {str(folder)}
    assert review == "scope: changed\n"


def test_final_selects_core_or_shots_when_ui_changed() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result, steps = _run(root, "--final", selector_exit=0)
    assert result.returncode == 0, result.stdout + result.stderr
    exprs = _browser_exprs(steps)
    assert "browser and firefox and (core or shots)" in exprs
    assert "browser and chrome and (core or shots)" in exprs
    assert "browser and smoke" in exprs


def test_final_keeps_core_when_no_ui_change() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result, steps = _run(root, "--final", selector_exit=10)
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.count(SKIP_LINE) == 1, result.stdout
    exprs = _browser_exprs(steps)
    assert "browser and firefox and core" in exprs
    assert "browser and chrome and core" in exprs
    assert not [expr for expr in exprs if "shots" in expr]


@pytest.mark.parametrize("code", [1, 2], ids=["exit-1", "exit-2"])
def test_selector_crash_runs_shots_without_folder(code: int) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result, steps = _run(root, "--browser", selector_exit=code)
    assert result.returncode == 0, result.stdout + result.stderr
    assert f"selector exit {code}, no picture folder" in result.stdout
    assert sorted(_browser_exprs(steps)) == ["browser and chrome", "browser and firefox"]
    assert _browser_shots(steps) == {""}


def test_missing_selector_runs_shots_without_folder() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root, selector=False)
        result, steps = _run(root, "--browser")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "scripts/dev/ui_changed.py missing, no picture folder" in result.stdout
    assert sorted(_browser_exprs(steps)) == ["browser and chrome", "browser and firefox"]
    assert _browser_shots(steps) == {""}


def test_caller_folder_always_runs_shots_into_that_folder() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        caller = root / "caller-pictures"
        result, steps = _run(root, "--browser", selector_exit=10, caller_dir=caller)
        selector_ran = (root / "shots").exists()
    assert result.returncode == 0, result.stdout + result.stderr
    assert f"pictures to {caller} (set by the caller)" in result.stdout
    assert sorted(_browser_exprs(steps)) == ["browser and chrome", "browser and firefox"]
    assert _browser_shots(steps) == {str(caller)}
    assert not selector_ran


@pytest.mark.parametrize("mode", ["--unit", "--merge"])
def test_other_modes_do_not_select_shots(mode: str) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result, _ = _run(root, mode, selector_exit=10)
        selector_ran = (root / "shots").exists()
    assert result.returncode == 0, result.stdout + result.stderr
    assert "screenshot tests" not in result.stdout
    assert not selector_ran


def test_caller_pytest_and_timing_env_do_not_change_final_steps(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with tempfile.TemporaryDirectory() as clean_tmp:
        clean_root = Path(clean_tmp)
        _sandbox(clean_root)
        _, clean_steps = _run(clean_root, "--final", selector_exit=10)
    clean_exprs = sorted(_browser_exprs(clean_steps))
    assert clean_exprs
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        monkeypatch.setenv("PYTEST_ADDOPTS", "-p no:cacheprovider")
        monkeypatch.setenv("KATA_BROWSER_TIMING_DIR", str(root / "timing"))
        result, steps = _run(root, "--final", selector_exit=10)
    assert result.returncode == 0, result.stdout + result.stderr
    assert sorted(_browser_exprs(steps)) == clean_exprs
    assert {step["pytest_addopts"] for step in steps} == {""}
    assert not [step for step in steps if "KATA_BROWSER_TIMING_DIR=" in " ".join(step["argv"])]


def test_header_states_the_shots_rule() -> None:
    header = "\n".join(
        line for line in SCRIPT.read_text(encoding="utf-8").splitlines() if line.startswith("#")
    )
    assert "scripts/dev/ui_changed.py" in header
    assert "KATA_BROWSER_SHOTS_DIR" in header
