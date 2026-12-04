"""scripts/dev/shots-report.py: check a screenshot dir against the expected shot list.

    scripts/dev/shots-report.py DIR

Expected shots come from tests/browser/shot_screens.json, read by load_shot_plan.
Each shot is named <screen>-<scheme>-<browser>-<width>.png (the PNG name keeps the
width only). Prints every non-empty shot found. A zero-byte PNG counts as missing.
Exits 0 when all expected shots exist, 1 when any is missing (each missing name
goes to stderr), 2 on bad usage.
"""

from __future__ import annotations

import sys
from collections.abc import Sequence
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from tests.browser.shots import ShotPlan, load_shot_plan  # noqa: E402 - needs REPO_ROOT on sys.path first


def expected_names(plan: ShotPlan) -> list[str]:
    """Every PNG name the plan requires, in screen, scheme, browser, width order."""
    return [
        f"{screen}-{scheme}-{browser}-{width}.png"
        for screen in plan.screens
        for scheme in plan.schemes
        for browser in plan.browsers
        for width, _height in plan.sizes
    ]


def main(argv: Sequence[str]) -> int:
    if len(argv) != 1:
        print("usage: shots-report.py DIR", file=sys.stderr)
        return 2
    found = sorted(path.name for path in Path(argv[0]).glob("*.png") if path.stat().st_size > 0)
    for name in found:
        print(f"found {name}")
    present = set(found)
    missing = [name for name in expected_names(load_shot_plan()) if name not in present]
    for name in missing:
        print(f"missing {name}", file=sys.stderr)
    return 1 if missing else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
