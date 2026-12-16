"""Report whether a git diff touches an extension path named in scripts/dev/extension-paths.txt.

Usage: paths_changed.py BASE_REF
Run from the repo root. Exit 0 when a changed path is listed (each hit is printed), 1 when none is,
2 when git cannot diff against BASE_REF or the list file cannot be read. A listed entry ending in "/" names a directory: it matches
every changed path under it. Any other entry matches only a path equal to it, so a path that merely
shares a prefix with a listed file does not match.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

LIST_FILE = Path(__file__).with_name("extension-paths.txt")
DIRECTORY_MARK = "/"
EXIT_HIT = 0
EXIT_MISS = 1
EXIT_ERROR = 2


def listed_paths(list_file: Path) -> frozenset[str]:
    """Return the repo-relative entries in list_file: one per line, blank lines ignored."""
    lines = list_file.read_text(encoding="utf-8").splitlines()
    return frozenset(line.strip() for line in lines if line.strip())


def is_listed(path: str, listed: frozenset[str]) -> bool:
    """Return True when path equals a listed entry, or lies under a listed directory entry."""
    if path in listed:
        return True
    return any(entry.endswith(DIRECTORY_MARK) and path.startswith(entry) for entry in listed)


def changed_paths(base_ref: str) -> list[str]:
    """Return the paths git reports as changed between base_ref and the working tree.

    --no-renames lists a renamed file under both its old and its new name, so a rename out of a
    listed path still hits. Raises subprocess.CalledProcessError when git cannot diff against base_ref.
    """
    result = subprocess.run(
        ["git", "diff", "--name-only", "--no-renames", base_ref, "--"],
        capture_output=True,
        text=True,
        check=True,
    )
    return [line for line in result.stdout.splitlines() if line]


def main(argv: list[str]) -> int:
    """Return the exit code for the changed paths against the listed extension paths."""
    if len(argv) != 1:
        print("usage: paths_changed.py BASE_REF", file=sys.stderr)
        return EXIT_ERROR
    base_ref = argv[0]
    try:
        changed = changed_paths(base_ref)
    except subprocess.CalledProcessError as err:
        print(
            f"paths_changed: git diff against {base_ref!r} failed: {err.stderr.strip()}",
            file=sys.stderr,
        )
        return EXIT_ERROR
    try:
        listed = listed_paths(LIST_FILE)
    except (OSError, UnicodeDecodeError) as err:
        print(f"paths_changed: cannot read {str(LIST_FILE)!r}: {err}", file=sys.stderr)
        return EXIT_ERROR
    hits = [path for path in changed if is_listed(path, listed)]
    for path in hits:
        print(f"extension path changed: {path}")
    return EXIT_HIT if hits else EXIT_MISS


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
