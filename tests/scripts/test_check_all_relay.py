"""scripts/dev/check-all.sh --relay and scripts/dev/relay_changed.py: the relay gate is its own mode.

The relay stub e2e files run only in the --relay mode (never in merge, unit, py or full), and the
relay_changed.py check reports a diff that touches a path listed in scripts/dev/relay-paths.txt.
The path checks read the script text; the flag check runs check-all.sh, which exits 2 before any
step runs; the path checks run relay_changed.py in a scratch git repo under tmp_path.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).parents[2]
CHECK_ALL = REPO_ROOT / "scripts" / "dev" / "check-all.sh"
RELAY_CHANGED = REPO_ROOT / "scripts" / "dev" / "relay_changed.py"
RELAY_E2E_FILES = ("tests/e2e/test_relay_stub_ok.py", "tests/e2e/test_relay_stub_cases.py")
RELAY_HIT_PATH = "worker/kata_worker/providers/relay.py"
RENAMED_RELAY_PATH = "worker/kata_worker/providers/relay_v2.py"
PREFIX_DECOY_PATH = "scripts/dev/stub_ollama_v2.py"
UNRELATED_PATH = "docs/notes.md"
GIT_IDENTITY = ("-c", "user.name=relay-test", "-c", "user.email=relay-test@example.invalid")


def _script_body() -> str:
    """Return check-all.sh from its mode case onward."""
    return CHECK_ALL.read_text(encoding="utf-8").split('\ncase "$MODE" in\n', 1)[1]


def _run_check_all(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(CHECK_ALL), *args],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )


def _git(repo: Path, *args: str) -> None:
    subprocess.run(
        ["git", *GIT_IDENTITY, "-C", str(repo), *args],
        capture_output=True,
        text=True,
        check=True,
    )


def _repo_after_change(repo: Path, changed_path: str) -> None:
    """Make a repo with one seed commit, then a second commit that adds changed_path."""
    _git(repo, "init", "-q")
    (repo / "seed.txt").write_text("seed\n", encoding="utf-8")
    _git(repo, "add", "seed.txt")
    _git(repo, "commit", "-q", "-m", "seed")
    target = repo / changed_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("changed\n", encoding="utf-8")
    _git(repo, "add", changed_path)
    _git(repo, "commit", "-q", "-m", "change")


def _run_relay_changed(repo: Path, base_ref: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(RELAY_CHANGED), base_ref],
        cwd=repo,
        capture_output=True,
        text=True,
        check=False,
    )


def test_relay_flag_cannot_combine_with_another_mode() -> None:
    result = _run_check_all("--relay", "--unit")

    assert result.returncode == 2
    assert "mode flags cannot be combined" in result.stderr


def test_relay_flag_is_in_the_mode_flag_list() -> None:
    script = CHECK_ALL.read_text(encoding="utf-8")

    assert re.search(r"--browser\|--relay\)", script) is not None


def test_relay_arm_builds_the_extension_and_runs_the_relay_e2e_files_with_browser_marker() -> None:
    arm = re.search(r"^  relay\) (.*) ;;$", _script_body(), re.M)
    assert arm is not None
    relay_fn = re.search(
        r"^run_relay\(\) \{\n(.*?)^\}$", CHECK_ALL.read_text(encoding="utf-8"), re.M | re.S
    )
    assert relay_fn is not None

    assert "build_extension" in arm.group(1)
    assert "start_postgres" in arm.group(1)
    for path in RELAY_E2E_FILES:
        assert path in relay_fn.group(1)
    assert "-m browser" in relay_fn.group(1)


def test_relay_fails_when_the_browser_is_missing() -> None:
    # Static check: the run_relay body fails (exit 1) on a missing browser and never returns 0.
    relay_fn = re.search(
        r"^run_relay\(\) \{\n(.*?)^\}$", CHECK_ALL.read_text(encoding="utf-8"), re.M | re.S
    )
    assert relay_fn is not None
    assert "exit 1" in relay_fn.group(1)
    assert "return 0" not in relay_fn.group(1)


def test_relay_runs_in_no_other_mode_arm() -> None:
    body = _script_body()
    for mode in ("unit", "py", "merge", "full", "ext", "editor", "browser"):
        arm = re.search(rf"^  {mode}\) (.*)$", body, re.M)
        assert arm is not None, f"check-all.sh has no {mode} arm"
        assert "run_relay" not in arm.group(1), f"the {mode} arm runs the relay e2e"


def test_relay_changed_hits_a_listed_path(tmp_path: Path) -> None:
    _repo_after_change(tmp_path, RELAY_HIT_PATH)

    result = _run_relay_changed(tmp_path, "HEAD~1")

    assert result.returncode == 0
    assert f"relay path changed: {RELAY_HIT_PATH}" in result.stdout


def test_relay_changed_misses_an_unlisted_path(tmp_path: Path) -> None:
    _repo_after_change(tmp_path, UNRELATED_PATH)

    result = _run_relay_changed(tmp_path, "HEAD~1")

    assert result.returncode == 1


def test_relay_changed_does_not_match_a_path_that_only_shares_a_prefix(tmp_path: Path) -> None:
    _repo_after_change(tmp_path, PREFIX_DECOY_PATH)

    result = _run_relay_changed(tmp_path, "HEAD~1")

    assert result.returncode == 1


def test_relay_changed_hits_a_rename_out_of_a_listed_path(tmp_path: Path) -> None:
    _git(tmp_path, "init", "-q")
    (tmp_path / RELAY_HIT_PATH).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / RELAY_HIT_PATH).write_text("relay\n", encoding="utf-8")
    _git(tmp_path, "add", RELAY_HIT_PATH)
    _git(tmp_path, "commit", "-q", "-m", "seed")
    _git(tmp_path, "mv", RELAY_HIT_PATH, RENAMED_RELAY_PATH)
    _git(tmp_path, "commit", "-q", "-m", "rename")

    result = _run_relay_changed(tmp_path, "HEAD~1")

    assert result.returncode == 0
    assert f"relay path changed: {RELAY_HIT_PATH}" in result.stdout


def test_relay_changed_exits_two_when_git_cannot_diff_the_base(tmp_path: Path) -> None:
    _repo_after_change(tmp_path, RELAY_HIT_PATH)

    result = _run_relay_changed(tmp_path, "no-such-ref")

    assert result.returncode == 2
    assert "no-such-ref" in result.stderr
