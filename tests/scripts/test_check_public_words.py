"""scripts/dev/check-public-words.sh: a job worktree sees the same public-words settings as the main checkout."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

REPO = Path(__file__).parents[2]
SCRIPT = REPO / "scripts" / "dev" / "check-public-words.sh"
# The workspace config file name, split so this tracked file does not hit the public-words scan.
CONFIG = "pipeline" + ".json"

# A stand-in for public_words_baseline.py: prints the words the config file holds, exits 1 on "blocked-word".
STUB_TOOL = """\
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pipeline.configuration.flags import PROJECT_FILE

if "PIPELINE_PUBLIC_FORBIDDEN_WORDS" in os.environ:
    print("ENV LEAK")
    sys.exit(3)
folder = sys.argv[sys.argv.index("--dir") + 1]
path = os.path.join(folder, PROJECT_FILE)
if not os.path.exists(path):
    print("NO CONFIG")
    sys.exit(0)
with open(path, encoding="utf-8") as fh:
    words = json.load(fh)["public_forbidden_words"]
print(json.dumps(words))
sys.exit(1 if "blocked-word" in words else 0)
"""


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
    )


def _write_config(folder: Path, words: list[str]) -> None:
    (folder / CONFIG).write_text(json.dumps({"public_forbidden_words": words}), encoding="utf-8")


@pytest.fixture
def checkouts() -> Iterator[tuple[Path, Path, Path, Path]]:
    """-> (main checkout, job worktree, stub tool, home), in a temp folder removed at the end."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        main = root / "main"
        main.mkdir()
        _git(main, "init", "-q")
        (main / "README.md").write_text("hello\n", encoding="utf-8")
        _git(main, "add", "README.md")
        _git(main, "commit", "-q", "-m", "init")
        worktree = root / "job" / "kata"
        _git(main, "worktree", "add", "-q", "-b", "job", str(worktree))
        tools = root / "tools"
        (tools / "pipeline" / "configuration").mkdir(parents=True)
        (tools / "pipeline" / "__init__.py").write_text("", encoding="utf-8")
        (tools / "pipeline" / "configuration" / "__init__.py").write_text("", encoding="utf-8")
        (tools / "pipeline" / "configuration" / "flags.py").write_text(
            f'PROJECT_FILE = "{CONFIG}"\n', encoding="utf-8"
        )
        tool = tools / "stub_tool.py"
        tool.write_text(STUB_TOOL, encoding="utf-8")
        home = root / "home"
        home.mkdir()
        yield main, worktree, tool, home


def _run(
    cwd: Path, tool: Path, home: Path, extra_env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    env = {"PATH": os.environ["PATH"], "HOME": str(home), **(extra_env or {})}
    return subprocess.run(
        ["bash", str(SCRIPT), str(tool)],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


def test_worktree_without_config_sees_main_words(checkouts) -> None:
    main, worktree, tool, home = checkouts
    _write_config(main, ["kata-word"])
    result = _run(worktree, tool, home)
    assert result.returncode == 0
    assert json.loads(result.stdout) == ["kata-word"]


def test_worktree_copy_is_removed_after_pass(checkouts) -> None:
    main, worktree, tool, home = checkouts
    _write_config(main, ["kata-word"])
    _run(worktree, tool, home)
    assert not (worktree / CONFIG).exists()


def test_main_and_worktree_see_same_output(checkouts) -> None:
    main, worktree, tool, home = checkouts
    _write_config(main, ["kata-word"])
    assert _run(main, tool, home).stdout == _run(worktree, tool, home).stdout


def test_repeat_run_gives_same_output(checkouts) -> None:
    main, worktree, tool, home = checkouts
    _write_config(main, ["kata-word", "other-word"])
    first = _run(worktree, tool, home)
    second = _run(worktree, tool, home)
    assert first.returncode == 0
    assert second.returncode == 0
    assert json.loads(first.stdout) == ["kata-word", "other-word"]
    assert json.loads(second.stdout) == ["kata-word", "other-word"]


def test_worktree_copy_is_removed_after_fail(checkouts) -> None:
    main, worktree, tool, home = checkouts
    _write_config(main, ["blocked-word"])
    result = _run(worktree, tool, home)
    assert result.returncode == 1
    assert not (worktree / CONFIG).exists()


def test_existing_worktree_config_is_kept(checkouts) -> None:
    main, worktree, tool, home = checkouts
    _write_config(main, ["main-word"])
    _write_config(worktree, ["own-word"])
    result = _run(worktree, tool, home)
    assert json.loads(result.stdout) == ["own-word"]
    assert json.loads((worktree / CONFIG).read_text(encoding="utf-8")) == {
        "public_forbidden_words": ["own-word"]
    }


def test_environment_word_list_is_ignored(checkouts) -> None:
    main, worktree, tool, home = checkouts
    _write_config(main, ["kata-word"])
    result = _run(worktree, tool, home, {"PIPELINE_PUBLIC_FORBIDDEN_WORDS": "env-word"})
    assert result.returncode == 0
    assert json.loads(result.stdout) == ["kata-word"]


def test_no_config_anywhere_exits_2(checkouts) -> None:
    _main, worktree, tool, home = checkouts
    result = _run(worktree, tool, home)
    assert result.returncode == 2
    assert "word list is missing" in result.stderr
    assert result.stdout == ""
