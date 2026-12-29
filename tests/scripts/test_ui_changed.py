"""Tests for scripts/dev/ui_changed.py, run against throwaway git repos built in a temp folder."""

from __future__ import annotations

import ast
import importlib.util
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from unittest.mock import patch

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SELECTOR = REPO_ROOT / "scripts" / "dev" / "ui_changed.py"
SETTINGS = REPO_ROOT / "scripts" / "dev" / "ui-paths.toml"
BASE_BRANCH = "main"
EXIT_NO_UI = 10
BASE_FILES = {
    "core/app.py": "print('core')\n",
    "extension/src/sidepanel.ts": "export const panel = 1;\n",
    "extension/src/ui/panel/panelCss.ts": "export const css = '';\n",
    "extension/src/ui/card/cardMain.tsx": "export const card = 1;\n",
    "tests/browser/shots.py": "SHOTS = 1\n",
}


@pytest.fixture
def root() -> Iterator[Path]:
    """Yield a temp folder that holds the test repo, a fake HOME and the cleanup of both."""
    with tempfile.TemporaryDirectory() as folder:
        yield Path(folder)


def _env(root: Path) -> dict[str, str]:
    """Return a clean environment: HOME is a temp folder, git may not look above root."""
    return {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(root / "home"),
        "GIT_CEILING_DIRECTORIES": str(root),
        "GIT_CONFIG_NOSYSTEM": "1",
    }


def _git(root: Path, *args: str) -> None:
    subprocess.run(
        [
            "git",
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            *args,
        ],
        cwd=root / "repo",
        env=_env(root),
        check=True,
        capture_output=True,
        text=True,
    )


def _write(folder: Path, files: dict[str, str]) -> None:
    for relative, text in files.items():
        target = folder / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")


def _install_selector(folder: Path) -> None:
    """Copy the selector and its settings to folder/scripts/dev, the layout the selector reads."""
    dev = folder / "scripts" / "dev"
    dev.mkdir(parents=True, exist_ok=True)
    shutil.copy(SELECTOR, dev / SELECTOR.name)
    shutil.copy(SETTINGS, dev / SETTINGS.name)


@pytest.fixture
def repo(root: Path) -> Path:
    """Return a git repo on BASE_BRANCH with one commit holding BASE_FILES and the selector installed."""
    folder = root / "repo"
    folder.mkdir()
    _install_selector(folder)
    _write(folder, BASE_FILES)
    _git(root, "init", "-q", "-b", BASE_BRANCH)
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "base")
    return folder


def _run(
    root: Path, cwd: Path, *args: str, base_ref: str = BASE_BRANCH
) -> subprocess.CompletedProcess[str]:
    env = _env(root) | {"KATA_UI_BASE_REF": base_ref}
    return subprocess.run(
        [sys.executable, str(cwd / "scripts" / "dev" / SELECTOR.name), *args],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


def test_backend_only_change_exits_10(root: Path, repo: Path) -> None:
    _write(repo, {"core/app.py": "print('changed')\n"})

    result = _run(root, repo)

    assert result.returncode == EXIT_NO_UI, result.stdout + result.stderr
    assert "no UI file changed" in result.stdout


def test_ui_file_change_exits_0(root: Path, repo: Path) -> None:
    _write(repo, {"extension/src/sidepanel.ts": "export const panel = 2;\n"})

    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "ui file changed: extension/src/sidepanel.ts" in result.stdout


def test_committed_ui_change_on_branch_counts(root: Path, repo: Path) -> None:
    _git(root, "switch", "-q", "-c", "feature")
    _write(repo, {"extension/src/sidepanel.ts": "export const panel = 2;\n"})
    _git(root, "commit", "-q", "-a", "-m", "change panel")

    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "ui file changed: extension/src/sidepanel.ts" in result.stdout


def test_ui_commit_on_base_after_fork_is_not_counted(root: Path, repo: Path) -> None:
    _git(root, "switch", "-q", "-c", "feature")
    _write(repo, {"core/app.py": "print('changed')\n"})
    _git(root, "commit", "-q", "-a", "-m", "change core")
    _git(root, "switch", "-q", BASE_BRANCH)
    _write(repo, {"extension/src/sidepanel.ts": "export const panel = 2;\n"})
    _git(root, "commit", "-q", "-a", "-m", "change panel on base")
    _git(root, "switch", "-q", "feature")

    result = _run(root, repo)

    assert result.returncode == EXIT_NO_UI, result.stdout + result.stderr
    assert "no UI file changed" in result.stdout


def test_rename_out_of_ui_path_counts_old_name(root: Path, repo: Path) -> None:
    _git(root, "mv", "extension/src/sidepanel.ts", "core/panel.ts")

    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "ui file changed: extension/src/sidepanel.ts" in result.stdout


def test_untracked_ui_file_counts(root: Path, repo: Path) -> None:
    _write(repo, {"tests/browser/test_shots_new.py": "SHOT = 2\n"})

    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "ui file changed: tests/browser/test_shots_new.py" in result.stdout


def test_untracked_non_ascii_ui_file_counts(root: Path, repo: Path) -> None:
    name = "extension/src/sidepanel_caf\u00e9.ts"
    _write(repo, {name: "export const cafe = 1;\n"})

    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert f"ui file changed: {name}" in result.stdout


def test_tracked_non_ascii_ui_file_change_counts(root: Path, repo: Path) -> None:
    name = "extension/src/ui/caf\u00e9.ts"
    _write(repo, {name: "export const cafe = 1;\n"})
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "add cafe")
    _write(repo, {name: "export const cafe = 2;\n"})

    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert f"ui file changed: {name}" in result.stdout


def test_chrome_key_change_counts(root: Path, repo: Path) -> None:
    _write(repo, {"extension/chrome-key.pub": "placeholder\n"})

    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "ui file changed: extension/chrome-key.pub" in result.stdout


def test_missing_base_ref_exits_0_with_reason(root: Path, repo: Path) -> None:
    _write(repo, {"core/app.py": "print('changed')\n"})

    result = _run(root, repo, base_ref="no-such-ref")

    assert result.returncode == 0, result.stdout + result.stderr
    assert "base ref 'no-such-ref' does not exist" in result.stdout


def test_git_error_exits_0_with_reason(root: Path) -> None:
    plain = root / "plain"
    _install_selector(plain)

    result = _run(root, plain)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "git failed" in result.stdout


@pytest.mark.parametrize(
    ("content", "reason"),
    [
        pytest.param(b"base_ref = \n", "cannot read settings", id="bad-toml"),
        pytest.param(b"base_ref = \xff\n", "cannot read settings", id="not-utf8"),
        pytest.param(b"base_ref = 1\n", "malformed settings", id="wrong-key-type"),
        pytest.param(None, "cannot read settings", id="missing-file"),
    ],
)
def test_malformed_settings_exits_0_with_reason(
    root: Path, repo: Path, content: bytes | None, reason: str
) -> None:
    settings = repo / "scripts" / "dev" / SETTINGS.name
    if content is None:
        settings.unlink()
    else:
        settings.write_bytes(content)

    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert reason in result.stdout


def test_head_at_merge_base_with_clean_tree_exits_0(root: Path, repo: Path) -> None:
    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "nothing to compare" in result.stdout


def test_undecided_diff_writes_scope_all_to_review(root: Path, repo: Path) -> None:
    review = root / "review"

    result = _run(root, repo, "--review-dir", str(review), base_ref="no-such-ref")

    assert result.returncode == 0, result.stdout + result.stderr
    assert (review / "REVIEW.txt").read_text(encoding="utf-8") == "scope: all\n"


@pytest.mark.parametrize(
    "shared",
    [
        "extension/src/ui/panelCss.ts",
        "extension/src/ui/panel/headerCss.ts",
        "extension/src/ui/sharedCss.ts",
        "extension/src/ui/tokens.ts",
        "extension/src/ui/jsx/wrapper.tsx",
    ],
)
def test_shared_style_change_writes_scope_all(root: Path, repo: Path, shared: str) -> None:
    _write(repo, {shared: "export const css = 'x';\n"})
    review = root / "review"

    result = _run(root, repo, "--review-dir", str(review))

    assert result.returncode == 0, result.stdout + result.stderr
    assert (review / "REVIEW.txt").read_text(encoding="utf-8") == "scope: all\n"


def test_review_dir_that_is_a_file_exits_2_with_reason(root: Path, repo: Path) -> None:
    _write(repo, {"extension/src/sidepanel.ts": "export const panel = 2;\n"})
    blocker = root / "blocker"
    blocker.write_text("not a folder\n", encoding="utf-8")

    result = _run(root, repo, "--review-dir", str(blocker))

    assert result.returncode == 2, result.stdout + result.stderr
    assert "cannot write REVIEW.txt" in result.stderr


def test_ui_change_writes_scope_changed_with_files(root: Path, repo: Path) -> None:
    _write(repo, {"extension/src/ui/card/cardMain.tsx": "export const card = 2;\n"})
    review = root / "review"

    result = _run(root, repo, "--review-dir", str(review))

    assert result.returncode == 0, result.stdout + result.stderr
    expected = "scope: changed\nextension/src/ui/card/cardMain.tsx\n"
    assert (review / "REVIEW.txt").read_text(encoding="utf-8") == expected


def test_shots_dir_prints_expanded_home_path(root: Path, repo: Path) -> None:
    result = _run(root, repo, "--shots-dir")

    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout == str(root / "home" / ".local" / "state" / "kata" / "shots") + "\n"


def test_settings_base_ref_used_when_env_unset(root: Path, repo: Path) -> None:
    _git(root, "update-ref", "refs/remotes/origin/master", "HEAD")
    _write(repo, {"core/app.py": "print('changed')\n"})

    result = subprocess.run(
        [sys.executable, str(repo / "scripts" / "dev" / SELECTOR.name)],
        cwd=repo,
        env=_env(root),
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == EXIT_NO_UI, result.stdout + result.stderr
    assert "no UI file changed" in result.stdout


def test_concept_scan_change_exits_10_and_ci_exits_0(root: Path, repo: Path) -> None:
    _write(repo, {"extension/src/conceptScan.ts": "export const scan = 2;\n"})

    result = _run(root, repo)
    ci = _run(root, repo, "--ci")

    assert result.returncode == EXIT_NO_UI, result.stdout + result.stderr
    assert ci.returncode == 0, ci.stdout + ci.stderr
    assert "ui file changed: extension/src/conceptScan.ts" in ci.stdout


def test_unrelated_browser_test_exits_10_and_ci_exits_0(root: Path, repo: Path) -> None:
    _write(repo, {"tests/browser/test_unrelated_probe.py": "PROBE = 1\n"})

    result = _run(root, repo)
    ci = _run(root, repo, "--ci")

    assert result.returncode == EXIT_NO_UI, result.stdout + result.stderr
    assert ci.returncode == 0, ci.stdout + ci.stderr
    assert "ui file changed: tests/browser/test_unrelated_probe.py" in ci.stdout


@pytest.mark.parametrize(
    "path",
    [
        "extension/src/sidepanelRows.ts",
        "extension/src/ui/panel/TabBar.tsx",
        "tests/browser/test_shots_float.py",
        "tests/browser/stub_core.py",
    ],
)
def test_screenshot_inputs_exit_0(root: Path, repo: Path, path: str) -> None:
    _write(repo, {path: "CHANGED = 2\n"})

    result = _run(root, repo)

    assert result.returncode == 0, result.stdout + result.stderr
    assert f"ui file changed: {path}" in result.stdout


def test_undecided_diff_with_ci_exits_0(root: Path, repo: Path) -> None:
    result = _run(root, repo, "--ci", base_ref="no-such-ref")

    assert result.returncode == 0, result.stdout + result.stderr
    assert "base ref 'no-such-ref' does not exist" in result.stdout


_SELECTOR_NAME = "ui_changed_under_test"
_DOM_WRITE = re.compile(
    r"createElement|innerHTML\s*=|textContent\s*=|classList\.(?:add|toggle|remove)"
    r"|\.style\.\w+\s*=|from ['\"]preact"
)


def _selector_module() -> ModuleType:
    """Load the selector script as a module, for its matching rules and settings loader."""
    spec = importlib.util.spec_from_file_location(_SELECTOR_NAME, SELECTOR)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, {_SELECTOR_NAME: module}):
        spec.loader.exec_module(module)
    return module


def _browser_imports(path: Path) -> set[str]:
    """Return the names of the tests/browser modules that path imports, inside functions too."""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            head, _, rest = node.module.removeprefix("tests.").partition(".")
            if head != "browser":
                continue
            if rest:
                names.add(rest.split(".")[0])
            else:
                names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                head, _, rest = alias.name.removeprefix("tests.").partition(".")
                if head == "browser" and rest:
                    names.add(rest.split(".")[0])
    return names


def _reached_browser_modules() -> list[str]:
    """Return the repo-relative paths of every tests/browser module the screenshot tests reach."""
    browser = REPO_ROOT / "tests" / "browser"
    pending = [*sorted(browser.glob("test_shots*.py")), browser / "conftest.py"]
    seen: set[Path] = set()
    while pending:
        path = pending.pop()
        if path in seen:
            continue
        seen.add(path)
        for name in _browser_imports(path):
            target = browser / f"{name}.py"
            if target.is_file():
                pending.append(target)
    return sorted(path.relative_to(REPO_ROOT).as_posix() for path in seen)


def test_every_reached_browser_helper_is_in_ui_paths() -> None:
    selector = _selector_module()
    settings = selector.load_settings(SETTINGS)

    missed = [
        rel
        for rel in _reached_browser_modules()
        if not selector._any_entry_matches(rel, settings.ui_paths)
    ]

    assert not missed, f"reached by the screenshot tests but not in ui_paths: {missed}"


def test_every_dom_writing_src_module_is_in_ui_paths() -> None:
    selector = _selector_module()
    settings = selector.load_settings(SETTINGS)
    src = REPO_ROOT / "extension" / "src"

    missed = []
    for path in sorted(src.rglob("*")):
        if path.suffix not in {".ts", ".tsx"}:
            continue
        if not _DOM_WRITE.search(path.read_text(encoding="utf-8")):
            continue
        rel = path.relative_to(REPO_ROOT).as_posix()
        if not selector._any_entry_matches(rel, settings.ui_paths):
            missed.append(rel)

    assert not missed, f"writes the DOM but not in ui_paths: {missed}"
