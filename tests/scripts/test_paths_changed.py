"""scripts/dev/paths_changed.py: the merge browser tier is chosen by the extension paths of a diff.

paths_changed.py reports a diff that touches a path listed in scripts/dev/extension-paths.txt. A
listed entry ending in "/" is a directory and matches every path under it; any other entry matches
only the path equal to it. The checks run paths_changed.py in a scratch git repo under tmp_path.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
PATHS_CHANGED = REPO_ROOT / "scripts" / "dev" / "paths_changed.py"
GIT_IDENTITY = ("-c", "user.name=paths-test", "-c", "user.email=paths-test@example.invalid")
EXTENSION_SOURCE = "extension/src/panel.ts"
BROWSER_TEST = "tests/browser/test_panel_flow.py"
DIRECTORY_DECOY = "extension-old/src/panel.ts"
PREFIX_DECOY = "tests/browser_notes.md"
UNRELATED_PATH = "docs/notes.md"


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


def _run_paths_changed(repo: Path, base_ref: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-I", str(PATHS_CHANGED), base_ref],
        cwd=repo,
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.mark.parametrize(
    "changed_path",
    [EXTENSION_SOURCE, BROWSER_TEST],
    ids=["extension-tree", "browser-tests"],
)
def test_paths_changed_hits_an_extension_path(tmp_path: Path, changed_path: str) -> None:
    _repo_after_change(tmp_path, changed_path)

    result = _run_paths_changed(tmp_path, "HEAD~1")

    assert result.returncode == 0, result.stdout + result.stderr
    assert f"extension path changed: {changed_path}" in result.stdout


def test_paths_changed_misses_an_unlisted_path(tmp_path: Path) -> None:
    _repo_after_change(tmp_path, UNRELATED_PATH)

    result = _run_paths_changed(tmp_path, "HEAD~1")

    assert result.returncode == 1, result.stdout + result.stderr
    assert result.stdout == ""


@pytest.mark.parametrize(
    "changed_path",
    [DIRECTORY_DECOY, PREFIX_DECOY],
    ids=["directory-prefix-decoy", "file-prefix-decoy"],
)
def test_paths_changed_does_not_match_a_path_that_only_shares_a_prefix(
    tmp_path: Path, changed_path: str
) -> None:
    _repo_after_change(tmp_path, changed_path)

    result = _run_paths_changed(tmp_path, "HEAD~1")

    assert result.returncode == 1, result.stdout + result.stderr


def test_paths_changed_hits_a_rename_out_of_an_extension_path(tmp_path: Path) -> None:
    _repo_after_change(tmp_path, EXTENSION_SOURCE)
    (tmp_path / DIRECTORY_DECOY).parent.mkdir(parents=True)
    _git(tmp_path, "mv", EXTENSION_SOURCE, DIRECTORY_DECOY)
    _git(tmp_path, "commit", "-q", "-m", "rename")

    result = _run_paths_changed(tmp_path, "HEAD~1")

    assert result.returncode == 0, result.stdout + result.stderr
    assert f"extension path changed: {EXTENSION_SOURCE}" in result.stdout


@pytest.mark.parametrize(
    "list_bytes",
    [None, b"\xff\xfe not utf-8\n"],
    ids=["list-file-absent", "list-file-not-utf-8"],
)
def test_paths_changed_exits_two_when_the_list_file_cannot_be_read(
    tmp_path: Path, list_bytes: bytes | None
) -> None:
    _repo_after_change(tmp_path, EXTENSION_SOURCE)
    script_dir = tmp_path / "dev"
    script_dir.mkdir()
    script = script_dir / "paths_changed.py"
    script.write_text(PATHS_CHANGED.read_text(encoding="utf-8"), encoding="utf-8")
    if list_bytes is not None:
        (script_dir / "extension-paths.txt").write_bytes(list_bytes)

    result = subprocess.run(
        [sys.executable, "-I", str(script), "HEAD~1"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 2, result.stdout + result.stderr
    assert "paths_changed: cannot read" in result.stderr
    assert result.stdout == ""


def test_paths_changed_exits_two_when_git_cannot_diff_the_base(tmp_path: Path) -> None:
    _repo_after_change(tmp_path, EXTENSION_SOURCE)

    result = _run_paths_changed(tmp_path, "no-such-ref")

    assert result.returncode == 2, result.stdout + result.stderr
    assert "paths_changed: git diff against 'no-such-ref' failed" in result.stderr
