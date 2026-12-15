"""scripts/dev/repeat-loaded.sh: repeat count, exit code, last line, scratch cleanup. Stub pytest, no browser."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "repeat-loaded.sh"
NODE_ID = "tests/scripts/test_repeat_loaded.py::test_node"

# Stub pytest: the parallel browser file (path under tests/browser/) always passes. Any other call
# counts, and the call numbered FAIL_ON fails, so one repeat of ten goes red. The match is on the
# file path, not on "-m browser": the script passes that marker to every call.
STUB = """#!/usr/bin/env bash
case "$*" in *tests/browser/*) exit 0 ;; esac
n=$(cat "$STUB_DIR/count" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$STUB_DIR/count"
[ "$n" -eq "$FAIL_ON" ] && exit 1
exit 0
"""


def _stub(tmp_path: Path) -> Path:
    stub = tmp_path / "stub-pytest.sh"
    stub.write_text(STUB, encoding="utf-8")
    stub.chmod(0o755)
    return stub


def _run(
    tmp_path: Path, args: list[str], *, fail_on: int = 0, tmpdir: Path | None = None
) -> subprocess.CompletedProcess[str]:
    stub_dir = tmp_path / "stub-state"
    stub_dir.mkdir(exist_ok=True)
    env = {
        **os.environ,
        "STUB_DIR": str(stub_dir),
        "FAIL_ON": str(fail_on),
        "TMPDIR": str(tmpdir or tmp_path),
    }
    return subprocess.run(
        ["bash", str(SCRIPT), NODE_ID, "--pytest-bin", str(_stub(tmp_path)), *args],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


def test_exit_code_and_last_line(tmp_path: Path):
    result = _run(tmp_path, ["--count", "10"], fail_on=3)
    assert result.returncode == 1, result.stderr
    last_line = result.stdout.strip().splitlines()[-1]
    assert last_line == "repeat-loaded: 10 repeats, 9 passed of 10"


def test_all_repeats_pass_exits_zero(tmp_path: Path):
    result = _run(tmp_path, [])
    assert result.returncode == 0, result.stderr
    last_line = result.stdout.strip().splitlines()[-1]
    assert last_line == "repeat-loaded: 10 repeats, 10 passed of 10"


def test_default_count_is_ten(tmp_path: Path):
    result = _run(tmp_path, [])
    assert result.stdout.strip().splitlines()[-1].startswith("repeat-loaded: 10 repeats")


def test_scratch_dir_is_removed_on_exit(tmp_path: Path):
    scratch_parent = tmp_path / "scratch-parent"
    scratch_parent.mkdir()
    result = _run(tmp_path, ["--count", "2"], fail_on=1, tmpdir=scratch_parent)
    assert result.returncode == 1, result.stderr
    assert list(scratch_parent.iterdir()) == []


def test_non_numeric_count_is_rejected(tmp_path: Path):
    result = _run(tmp_path, ["--count", "many"])
    assert result.returncode == 2
    assert "--count must be a positive integer" in result.stderr
