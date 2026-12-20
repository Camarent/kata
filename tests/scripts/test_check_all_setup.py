"""scripts/dev/check-all.sh --setup: a fresh .venv also gets requirements-browser.txt, when that file exists.

Runs a copy of the script in a temp sandbox with a stub uv that logs its argument lists (no network,
no real install). The sandbox is removed when each test ends.
"""

from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "check-all.sh"

# Stub uv: appends its argument list to the log, one line per call. "uv venv" creates .venv, as the real one does.
STUB_UV = """#!/usr/bin/env bash
echo "$*" >> "$UV_STUB_LOG"
if [ "$1" = venv ]; then mkdir -p .venv/bin; fi
"""
PYPROJECT = """[project]
dependencies = ["pytest"]

[dependency-groups]
dev = ["ruff"]
"""
BROWSER_REQUIREMENTS = "selenium==4.0.0\n"


# Stub python: answers "--version" with the given version, as the real .venv/bin/python does.
STUB_PYTHON = """#!/usr/bin/env bash
echo "Python $VENV_PY_VERSION"
"""


def _setup_run(
    root: Path,
    browser_requirements: bool,
    venv_python_version: str | None = None,
    pyproject: str = PYPROJECT,
) -> tuple[subprocess.CompletedProcess[str], str]:
    """Run check-all.sh --setup in ROOT; return the result and the uv call log.

    With venv_python_version set, a stub .venv/bin/python reporting that version exists before the run.
    """
    (root / "scripts" / "dev").mkdir(parents=True)
    (root / "scripts" / "dev" / "check-all.sh").write_text(
        SCRIPT.read_text(encoding="utf-8"), encoding="utf-8"
    )
    (root / "pyproject.toml").write_text(pyproject, encoding="utf-8")
    if browser_requirements:
        (root / "requirements-browser.txt").write_text(BROWSER_REQUIREMENTS, encoding="utf-8")
    for rel in ("extension/node_modules", "editor/node_modules"):
        (root / rel).mkdir(parents=True)
    if venv_python_version is not None:
        (root / ".venv" / "bin").mkdir(parents=True)
        venv_python = root / ".venv" / "bin" / "python"
        venv_python.write_text(STUB_PYTHON, encoding="utf-8")
        venv_python.chmod(0o755)
    (root / "bin").mkdir()
    uv = root / "bin" / "uv"
    uv.write_text(STUB_UV, encoding="utf-8")
    uv.chmod(0o755)
    log = root / "uv.log"
    env = dict(
        os.environ,
        PATH=f"{root / 'bin'}{os.pathsep}{os.environ['PATH']}",
        UV_STUB_LOG=str(log),
        VENV_PY_VERSION=venv_python_version or "",
        TMPDIR=str(root),
        XDG_STATE_HOME=str(root),
    )
    result = subprocess.run(
        ["bash", str(root / "scripts" / "dev" / "check-all.sh"), "--setup"],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
        env=env,
    )
    calls = log.read_text(encoding="utf-8") if log.exists() else ""
    return result, calls


def test_setup_installs_browser_requirements_after_the_project_deps() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        result, calls = _setup_run(Path(tmp), browser_requirements=True)
    assert result.returncode == 0, result.stdout + result.stderr
    lines = calls.splitlines()
    project_calls = [i for i, line in enumerate(lines) if "-r .venv/requirements.txt" in line]
    browser_calls = [i for i, line in enumerate(lines) if "-r requirements-browser.txt" in line]
    assert len(project_calls) == 1, calls
    assert len(browser_calls) == 1, calls
    assert "pip install" in lines[browser_calls[0]], calls
    assert project_calls[0] < browser_calls[0], calls


def test_setup_without_browser_requirements_installs_no_browser_deps() -> None:
    # Decoy: with no requirements-browser.txt, the project install still runs but no browser install does.
    with tempfile.TemporaryDirectory() as tmp:
        result, calls = _setup_run(Path(tmp), browser_requirements=False)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "-r .venv/requirements.txt" in calls, calls
    assert "requirements-browser.txt" not in calls, calls


def test_setup_passes_the_pyproject_index_to_the_project_install() -> None:
    # A decoy index listed first: torch must still resolve to the index its source names.
    index = (
        '\n[[tool.uv.index]]\nname = "decoy"\nurl = "https://example.invalid/decoy"\n'
        '\n[[tool.uv.index]]\nname = "x"\nurl = "https://example.invalid/cpu"\n'
        '\n[tool.uv.sources]\ntorch = { index = "x" }\n'
    )
    with tempfile.TemporaryDirectory() as tmp:
        result, calls = _setup_run(
            Path(tmp), browser_requirements=False, pyproject=PYPROJECT + index
        )
    assert result.returncode == 0, result.stdout + result.stderr
    lines = calls.splitlines()
    project = [i for i, line in enumerate(lines) if "-r .venv/requirements.txt" in line]
    torch = [i for i, line in enumerate(lines) if "--index-url https://example.invalid/cpu" in line]
    assert len(project) == 1, calls
    assert len(torch) == 1, calls
    assert lines[torch[0]].rstrip().endswith(" torch"), calls
    assert torch[0] < project[0], calls
    # The project install keeps the default index: no second index, no best-match strategy.
    assert "example.invalid" not in lines[project[0]], calls
    assert "unsafe-best-match" not in calls, calls
    assert "--extra-index-url" not in calls, calls


def test_setup_fails_when_the_torch_source_names_a_missing_index() -> None:
    index = (
        '\n[[tool.uv.index]]\nname = "decoy"\nurl = "https://example.invalid/decoy"\n'
        '\n[tool.uv.sources]\ntorch = { index = "misspelt" }\n'
    )
    with tempfile.TemporaryDirectory() as tmp:
        result, calls = _setup_run(
            Path(tmp), browser_requirements=False, pyproject=PYPROJECT + index
        )
    assert result.returncode != 0, result.stdout + result.stderr
    assert "misspelt" in result.stderr, result.stderr
    assert " torch" not in calls, calls
    assert "-r .venv/requirements.txt" not in calls, calls


def test_setup_rebuilds_a_venv_on_the_wrong_python_minor() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        result, calls = _setup_run(
            Path(tmp), browser_requirements=False, venv_python_version="3.11.9"
        )
    assert result.returncode == 0, result.stdout + result.stderr
    venv_calls = [line for line in calls.splitlines() if line.startswith("venv ")]
    assert len(venv_calls) == 1, calls
    assert "--clear" in venv_calls[0], calls
    assert "--python 3.14" in venv_calls[0], calls


def test_setup_leaves_a_venv_on_the_pinned_python_minor_untouched() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        result, calls = _setup_run(
            Path(tmp), browser_requirements=False, venv_python_version="3.14.2"
        )
    assert result.returncode == 0, result.stdout + result.stderr
    assert not [line for line in calls.splitlines() if line.startswith("venv ")], calls
