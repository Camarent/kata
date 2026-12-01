"""Check a built extension folder before it is zipped or published.

Usage: python3 -I scripts/release/check_bundle.py <dist_dir> [--version X.Y.Z]

Fails (exit 1, one line per problem) when the folder has no manifest.json, when `--version` is
given and the manifest version differs, or when any file holds a placeholder or private host:
the add-on is generic and learns its Pocket ID settings from core, so no authority, client id
or tailnet name may be baked in.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

FORBIDDEN = ("pocket-id.invalid", ".ts.net")


def bundle_problems(dist_dir: Path, version: str | None = None) -> list[str]:
    """Return one message per problem found in `dist_dir`; an empty list means the bundle is fine."""
    manifest = dist_dir / "manifest.json"
    if not manifest.is_file():
        return [f"{dist_dir}: no manifest.json"]
    problems: list[str] = []
    found = json.loads(manifest.read_text(encoding="utf-8")).get("version")
    if version is not None and found != version:
        problems.append(f"manifest version {found!r} is not {version!r}")
    for path in sorted(p for p in dist_dir.rglob("*") if p.is_file()):
        text = path.read_bytes().decode("utf-8", errors="ignore")
        problems.extend(
            f"{path.relative_to(dist_dir).as_posix()} contains {needle!r}"
            for needle in FORBIDDEN
            if needle in text
        )
    return problems


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dist_dir", type=Path)
    parser.add_argument("--version")
    args = parser.parse_args(argv)
    problems = bundle_problems(args.dist_dir, args.version)
    for line in problems:
        print(f"check_bundle: {line}", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
