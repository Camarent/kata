"""Select the screenshot tests: report whether a UI file changed since the merge base.

Usage: ui_changed.py [--review-dir DIR] [--shots-dir] [--ci]
Run from the repo root. Settings come from the settings file next to this script.
Exit 0 when a UI file changed, or when the diff cannot be decided (the reason is printed).
Exit 10 only when the diff was decided and holds no UI file. Exit 2 when --shots-dir cannot read the settings, or when REVIEW.txt cannot be written.
--ci matches the wide list ci_ui_paths instead of ui_paths (the CI run keeps every browser test selected).
--review-dir DIR writes REVIEW.txt into DIR: "scope: all" when a shared style file changed or the diff
cannot be decided, else "scope: changed" followed by the changed UI files.
--shots-dir prints the shots folder with "~" expanded.
KATA_UI_BASE_REF overrides base_ref from the settings.
"""

from __future__ import annotations

import argparse
import fnmatch
import os
import subprocess
import sys
import tomllib
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path

SETTINGS_NAME = "ui-paths.toml"
SETTINGS_FILE = Path(__file__).with_name(SETTINGS_NAME)
BASE_REF_ENV = "KATA_UI_BASE_REF"
REVIEW_NAME = "REVIEW.txt"
SCOPE_ALL = "scope: all"
SCOPE_CHANGED = "scope: changed"
EXIT_OK = 0
EXIT_NO_UI = 10
EXIT_ERROR = 2
GIT_MISSING_REF = 1


class SettingsError(Exception):
    """The settings file cannot be read or does not hold the expected keys."""


class GitError(Exception):
    """git failed; the message is its stderr."""


@dataclass(frozen=True, slots=True)
class Settings:
    base_ref: str
    shots_dir: str
    ui_paths: tuple[str, ...]
    ci_ui_paths: tuple[str, ...]
    shared_style_paths: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Undecided:
    reason: str


@dataclass(frozen=True, slots=True)
class Decision:
    ui_files: tuple[str, ...]
    shared_changed: bool


def _text(data: dict[str, object], key: str) -> str:
    value = data.get(key)
    if not isinstance(value, str):
        raise TypeError(f"key {key!r} must be a string")
    return value


def _texts(data: dict[str, object], key: str) -> tuple[str, ...]:
    value = data.get(key)
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise TypeError(f"key {key!r} must be a list of strings")
    return tuple(value)


def load_settings(path: Path) -> Settings:
    """Return the settings read from path; raise SettingsError when it is unreadable or malformed."""
    try:
        with path.open("rb") as handle:
            data = tomllib.load(handle)
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as err:
        raise SettingsError(f"cannot read settings {str(path)!r}: {err}") from err
    try:
        return Settings(
            base_ref=_text(data, "base_ref"),
            shots_dir=_text(data, "shots_dir"),
            ui_paths=_texts(data, "ui_paths"),
            ci_ui_paths=_texts(data, "ci_ui_paths"),
            shared_style_paths=_texts(data, "shared_style_paths"),
        )
    except TypeError as err:
        raise SettingsError(f"malformed settings {str(path)!r}: {err}") from err


def _git(*args: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(["git", *args], capture_output=True, text=True, check=False)
    except OSError as err:
        raise GitError(f"cannot run git: {err}") from err


def _git_text(*args: str) -> str:
    """Return the stdout of git; raise GitError with its stderr when git fails."""
    result = _git(*args)
    if result.returncode != 0:
        raise GitError(result.stderr.strip() or f"git exit {result.returncode}")
    return result.stdout


def _entry_matches(path: str, entry: str) -> bool:
    if entry.endswith("/"):
        return path.startswith(entry)
    if "*" in entry:
        return fnmatch.fnmatchcase(path, entry)
    return path == entry


def _any_entry_matches(path: str, entries: Iterable[str]) -> bool:
    return any(_entry_matches(path, entry) for entry in entries)


def _ref_exists(ref: str) -> bool:
    """Return False when git knows no commit named ref; raise GitError when git itself fails."""
    result = _git("rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}")
    if result.returncode == GIT_MISSING_REF:
        return False
    if result.returncode != 0:
        raise GitError(result.stderr.strip() or f"git exit {result.returncode}")
    return True


def decide(settings: Settings, ci: bool = False) -> Decision | Undecided:
    """Return which UI files differ from the merge base of base_ref and HEAD, or why that is unknown.

    ci selects the wide ci_ui_paths list instead of ui_paths.
    """
    base_ref = os.environ.get(BASE_REF_ENV) or settings.base_ref
    try:
        if not _ref_exists(base_ref):
            return Undecided(f"base ref {base_ref!r} does not exist")
        merge_base = _git_text("merge-base", base_ref, "HEAD").strip()
        head = _git_text("rev-parse", "HEAD").strip()
        tracked = _git_text("diff", "-z", "--name-only", "--no-renames", merge_base, "--")
        untracked = _git_text("ls-files", "-z", "--others", "--exclude-standard")
    except GitError as err:
        return Undecided(f"git failed: {err}")
    changed = sorted({path for path in (*tracked.split("\0"), *untracked.split("\0")) if path})
    if head == merge_base and not changed:
        return Undecided("HEAD is the merge base and the tree is clean: nothing to compare")
    shared = [path for path in changed if _any_entry_matches(path, settings.shared_style_paths)]
    selected = settings.ci_ui_paths if ci else settings.ui_paths
    ui_files = tuple(
        path
        for path in changed
        if _any_entry_matches(path, selected)
        or _any_entry_matches(path, settings.shared_style_paths)
    )
    return Decision(ui_files=ui_files, shared_changed=bool(shared))


def write_review(review_dir: str, decision: Decision | None) -> None:
    """Write REVIEW.txt into review_dir; decision None means the diff could not be decided."""
    if decision is None or decision.shared_changed:
        lines = [SCOPE_ALL]
    else:
        lines = [SCOPE_CHANGED, *decision.ui_files]
    folder = Path(review_dir)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / REVIEW_NAME).write_text("".join(f"{line}\n" for line in lines), encoding="utf-8")


def _write_review_or_report(review_dir: str, decision: Decision | None) -> int:
    """Return EXIT_OK after writing REVIEW.txt; print the reason and return EXIT_ERROR when it fails."""
    try:
        write_review(review_dir, decision)
    except OSError as err:
        print(f"ui_changed: cannot write {REVIEW_NAME} in {review_dir!r}: {err}", file=sys.stderr)
        return EXIT_ERROR
    return EXIT_OK


def report_undecided(reason: str, review_dir: str | None) -> int:
    print(f"ui_changed: cannot decide, screenshot tests stay selected: {reason}")
    if review_dir:
        return _write_review_or_report(review_dir, None)
    return EXIT_OK


def report_decision(decision: Decision, review_dir: str | None) -> int:
    if review_dir and _write_review_or_report(review_dir, decision) != EXIT_OK:
        return EXIT_ERROR
    if not decision.ui_files:
        print("ui_changed: no UI file changed")
        return EXIT_NO_UI
    for path in decision.ui_files:
        print(f"ui file changed: {path}")
    return EXIT_OK


def parse_args(argv: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Report whether a UI file changed since the merge base."
    )
    parser.add_argument("--review-dir", help="folder that receives REVIEW.txt")
    parser.add_argument(
        "--shots-dir", action="store_true", help="print the expanded shots folder and exit"
    )
    parser.add_argument(
        "--ci", action="store_true", help="match the wide CI list ci_ui_paths"
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str]) -> int:
    """Return the exit code of the selector for the command-line arguments argv."""
    args = parse_args(argv)
    try:
        settings = load_settings(SETTINGS_FILE)
    except SettingsError as err:
        if args.shots_dir:
            print(f"ui_changed: {err}", file=sys.stderr)
            return EXIT_ERROR
        return report_undecided(str(err), args.review_dir)
    if args.shots_dir:
        print(os.path.expanduser(settings.shots_dir))
        return EXIT_OK
    outcome = decide(settings, args.ci)
    if isinstance(outcome, Undecided):
        return report_undecided(outcome.reason, args.review_dir)
    return report_decision(outcome, args.review_dir)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
