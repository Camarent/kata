"""scripts/dev/shots-report.py: check a screenshot dir against the expected shot list.

    scripts/dev/shots-report.py DIR

Expected shots come from tests/browser/shot_screens.json, read by load_shot_plan.
Each shot is named <screen>-<scheme>-<browser>-<width>.png (the PNG name keeps the
width only). Scan-quality shots are named scan-quality-<state>-<browser>-<scheme>-<surface>.png.
Prints every non-empty shot found. A zero-byte PNG counts as missing.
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
    """Every PNG name the plan requires: the screen matrix, then the scan-quality shots."""
    matrix = [
        f"{screen}-{scheme}-{browser}-{width}.png"
        for screen in plan.screens
        for scheme in plan.schemes
        for browser in plan.browsers
        for width, _height in plan.sizes
    ]
    scan_quality = [
        f"scan-quality-{state}-{browser}-{scheme}-{surface}.png"
        for state in plan.scan_quality_states
        for browser in plan.browsers
        for scheme in plan.schemes
        for surface in plan.scan_quality_surfaces
    ]
    return matrix + scan_quality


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
