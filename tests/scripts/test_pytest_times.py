"""scripts/dev/pytest_times.py and its check-all step: the wall time line, the budget WARNING and the
slowest tests, from a synthetic junit report. Subprocess runs use a temp HOME and temp dirs under
tmp_path, which pytest keeps only for the run, and write no home path into any file.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "pytest_times.py"
CHECK_ALL = REPO_ROOT / "scripts" / "dev" / "check-all.sh"
PREFIX = "check-all: "

# Junit case the stub writes for every pytest step: pytest_times.py prints it as "classname::name".
STUB_CASE = "tests.sandbox::test_stub_case"
# Stub for KATA_QRUN: every step exits 0; a step given --junitxml=PATH writes a one-testcase report
# to PATH, as pytest does, and any other step writes nothing.
STUB_QRUN = """import sys
from pathlib import Path

JUNIT_FLAG = "--junitxml="
for arg in sys.argv:
    if arg.startswith(JUNIT_FLAG):
        Path(arg[len(JUNIT_FLAG):]).write_text(
            '<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest">'
            '<testcase classname="tests.sandbox" name="test_stub_case" time="0.5"/>'
            "</testsuite></testsuites>",
            encoding="utf-8",
        )
sys.exit(0)
"""
STUB_PG = "#!/usr/bin/env bash\nexit 0\n"
# install-browsers.sh: --print-dir prints a path, --status fails (browsers missing).
STUB_BROWSERS = """#!/usr/bin/env bash
case "$1" in
  --print-dir) echo /nonexistent ;;
  *) exit 1 ;;
esac
"""
STUB_PYTHON = '#!/usr/bin/env bash\necho "Python 3.14.0"\n'


def _write_junit(path: Path, times: list[tuple[str, float]]) -> None:
    rows = "".join(
        f'<testcase classname="tests.sample" name="{name}" time="{seconds}"/>'
        for name, seconds in times
    )
    path.write_text(
        f'<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest">{rows}'
        "</testsuite></testsuites>",
        encoding="utf-8",
    )


def _run_times(
    tmp_path: Path, junit: Path, seconds: str, budget: str
) -> subprocess.CompletedProcess[str]:
    home = tmp_path / "home"
    home.mkdir()
    env = {"PATH": os.environ["PATH"], "HOME": str(home)}
    return subprocess.run(
        [sys.executable, "-I", str(SCRIPT), str(junit), seconds, budget],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
        env=env,
    )


def test_prints_wall_time_and_the_ten_slowest_tests_slowest_first(tmp_path: Path) -> None:
    junit = tmp_path / "junit.xml"
    _write_junit(junit, [(f"test_{i:02d}", i * 0.5) for i in range(1, 13)])
    result = _run_times(tmp_path, junit, "42", "480")
    assert result.returncode == 0, result.stderr
    lines = result.stdout.splitlines()
    assert lines[0] == f"{PREFIX}pytest wall time 42s (budget 480s)"
    slowest = [line for line in lines if "tests.sample::" in line]
    names = [line.rsplit("::", 1)[1] for line in slowest]
    assert names == [f"test_{i:02d}" for i in range(12, 2, -1)], names
    assert all(line.startswith(PREFIX) for line in lines), lines


@pytest.mark.parametrize(
    ("seconds", "budget", "warns"),
    [
        ("481", "480", True),
        ("480", "480", False),
        ("10", "480", False),
        ("0", "-1", True),
    ],
    ids=["over", "equal", "under", "negative-budget"],
)
def test_warns_only_when_seconds_are_over_the_budget(
    tmp_path: Path, seconds: str, budget: str, warns: bool
) -> None:
    junit = tmp_path / "junit.xml"
    _write_junit(junit, [("test_a", 1.0)])
    result = _run_times(tmp_path, junit, seconds, budget)
    assert result.returncode == 0, result.stderr
    warning_lines = [line for line in result.stdout.splitlines() if "WARNING" in line]
    assert bool(warning_lines) is warns, result.stdout
    if warns:
        assert warning_lines[0].startswith(PREFIX)
        assert seconds in warning_lines[0] and budget in warning_lines[0], warning_lines[0]


@pytest.mark.parametrize(
    "content",
    [None, "not xml at all", "<testsuites><testcase name='t' time='soon'/></testsuites>"],
    ids=["missing", "broken-xml", "non-numeric-time"],
)
def test_missing_or_broken_report_prints_one_unavailable_line(
    tmp_path: Path, content: str | None
) -> None:
    junit = tmp_path / "junit.xml"
    if content is not None:
        junit.write_text(content, encoding="utf-8")
    result = _run_times(tmp_path, junit, "42", "480")
    assert result.returncode == 0, result.stderr
    unavailable = [line for line in result.stdout.splitlines() if "unavailable" in line]
    assert len(unavailable) == 1, result.stdout
    assert unavailable[0].startswith(PREFIX)


def _sandbox(root: Path) -> None:
    """Copy check-all.sh and pytest_times.py into ROOT with stub tools, as the _sandbox pattern does."""
    (root / "scripts" / "dev").mkdir(parents=True)
    for name in ("check-all.sh", "pytest_times.py"):
        (root / "scripts" / "dev" / name).write_text(
            (CHECK_ALL.parent / name).read_text(encoding="utf-8"), encoding="utf-8"
        )
    for rel, text in (
        ("scripts/dev/pg.sh", STUB_PG),
        ("scripts/dev/install-browsers.sh", STUB_BROWSERS),
    ):
        (root / rel).write_text(text, encoding="utf-8")
        (root / rel).chmod(0o755)
    (root / "qrun.py").write_text(STUB_QRUN, encoding="utf-8")
    (root / ".venv" / "bin").mkdir(parents=True)
    (root / ".venv" / "bin" / "python").write_text(STUB_PYTHON, encoding="utf-8")
    (root / ".venv" / "bin" / "python").chmod(0o755)
    for rel in (
        "extension/node_modules",
        "extension/dist",
        "editor/node_modules",
        "extension/tools-js/node_modules",
    ):
        (root / rel).mkdir(parents=True)


def _run_merge_sandbox(root: Path, budget: str) -> subprocess.CompletedProcess[str]:
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(root / "home"),
        "KATA_QRUN": str(root / "qrun.py"),
        "TMPDIR": str(root),
        "XDG_STATE_HOME": str(root),
        "KATA_PYTEST_BUDGET_SECONDS": budget,
    }
    return subprocess.run(
        ["bash", str(root / "scripts" / "dev" / "check-all.sh"), "--merge"],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
        env=env,
    )


def test_merge_run_prints_time_lines_and_warns_over_a_negative_budget(tmp_path: Path) -> None:
    _sandbox(tmp_path)
    result = _run_merge_sandbox(tmp_path, budget="-1")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "check-all: pytest wall time" in result.stdout, result.stdout
    assert STUB_CASE in result.stdout, result.stdout
    assert "WARNING" in result.stdout, result.stdout


def test_merge_run_prints_time_lines_within_the_default_budget(tmp_path: Path) -> None:
    _sandbox(tmp_path)
    result = _run_merge_sandbox(tmp_path, budget="480")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "check-all: pytest wall time" in result.stdout, result.stdout
    assert STUB_CASE in result.stdout, result.stdout
    assert "WARNING" not in result.stdout, result.stdout
