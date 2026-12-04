"""scripts/dev/shots-report.py: check a screenshot dir against the expected shot list.

    scripts/dev/shots-report.py DIR

Expected shots come from tests/browser/shot_screens.json. Each shot is named
<screen>-<scheme>-<browser>-<width>.png (the PNG name keeps the width only).
Prints every shot found. Exits 0 when all expected shots exist, 1 when any is
missing (each missing name goes to stderr), 2 on bad usage.
"""

from __future__ import annotations

import json
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

SCREEN_LIST = Path(__file__).resolve().parents[2] / "tests" / "browser" / "shot_screens.json"


@dataclass(frozen=True, slots=True)
class ShotPlan:
    screens: tuple[str, ...]
    browsers: tuple[str, ...]
    sizes: tuple[tuple[int, int], ...]
    schemes: tuple[str, ...]


def load_plan(path: Path) -> ShotPlan:
    """Parse the screen list; raises KeyError or ValueError when a key or size is malformed."""
    data = json.loads(path.read_text(encoding="utf-8"))
    return ShotPlan(
        screens=tuple(data["screens"]),
        browsers=tuple(data["browsers"]),
        sizes=tuple((int(width), int(height)) for width, height in data["sizes"]),
        schemes=tuple(data["schemes"]),
    )


def expected_names(plan: ShotPlan) -> list[str]:
    """Every PNG name the plan requires, in screen, scheme, browser, width order."""
    return [
        f"{screen}-{scheme}-{browser}-{width}.png"
        for screen in plan.screens
        for scheme in plan.schemes
        for browser in plan.browsers
        for width, _height in plan.sizes
    ]


def main(argv: Sequence[str], plan_path: Path = SCREEN_LIST) -> int:
    if len(argv) != 1:
        print("usage: shots-report.py DIR", file=sys.stderr)
        return 2
    found = sorted(path.name for path in Path(argv[0]).glob("*.png"))
    for name in found:
        print(f"found {name}")
    present = set(found)
    missing = [name for name in expected_names(load_plan(plan_path)) if name not in present]
    for name in missing:
        print(f"missing {name}", file=sys.stderr)
    return 1 if missing else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
