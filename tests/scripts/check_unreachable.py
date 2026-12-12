"""Check the built prototype shots against unreachable.md in the design-conformance folder of the main checkout.

    .venv/bin/python tests/scripts/check_unreachable.py

Every inventory id must have either all of its built PNGs (light and dark, firefox and chrome, each width)
or one `- <id>: <reason>` line under `## Unreachable` in unreachable.md, never both. Prints the folder
checked, then one FAIL line per problem, and exits 1 when there is any problem.
"""

from __future__ import annotations

import ast
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from tests.browser.shots import load_shot_plan  # noqa: E402 - needs REPO_ROOT on sys.path first

CONFORM_RELATIVE = ".work/design-conformance"
BUILT_DIR_NAME = "built-proto"
REPORT_NAME = "unreachable.md"
UNREACHABLE_HEADING = "## Unreachable"
INVENTORY_PATH = REPO_ROOT / "extension" / "tests" / "fixtures" / "screen-inventory.json"
PROTO_SHOTS_PATH = REPO_ROOT / "tests" / "browser" / "proto_shots.py"
ALIASES_NAME = "INVENTORY_ALIASES"


def main_checkout() -> Path:
    """Return the main checkout: the parent of the shared git directory."""
    result = subprocess.run(
        ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return Path(result.stdout.strip()).parent


def inventory_ids() -> list[str]:
    """Every id of screen-inventory.json, in file order."""
    return [entry["id"] for entry in json.loads(INVENTORY_PATH.read_text(encoding="utf-8"))]


def inventory_aliases() -> dict[str, str]:
    """The INVENTORY_ALIASES literal of proto_shots.py, read without importing the test module."""
    tree = ast.parse(PROTO_SHOTS_PATH.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == ALIASES_NAME for target in node.targets
        ):
            return ast.literal_eval(node.value)
    raise ValueError(f"no {ALIASES_NAME} assignment in {PROTO_SHOTS_PATH}")


def unreachable_reasons(report: Path) -> tuple[dict[str, str], list[str]]:
    """Read the `- <id>: <reason>` lines under `## Unreachable`.

    Returns the reason by id, and one problem per line that is not `- <id>: <reason>` or repeats an id.
    """
    reasons: dict[str, str] = {}
    problems: list[str] = []
    in_section = False
    for line in report.read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            in_section = line.strip() == UNREACHABLE_HEADING
            continue
        if not in_section or not line.startswith("- "):
            continue
        screen_id, separator, reason = line[2:].partition(": ")
        if not separator:
            problems.append(f"Unreachable line has no `: <reason>`: {line}")
        elif screen_id in reasons:
            problems.append(f"Unreachable lists {screen_id} twice")
        else:
            reasons[screen_id] = reason
    return reasons, problems


def id_problems(
    screen_id: str,
    built_dir: Path,
    aliases: dict[str, str],
    reasons: dict[str, str],
) -> list[str]:
    """Return the problems of one inventory id: its PNGs and its Unreachable line must agree."""
    plan = load_shot_plan()
    built_name = aliases.get(screen_id, screen_id)
    names = [
        f"{built_name}-{scheme}-{browser}-{width}.png"
        for scheme in plan.schemes
        for browser in plan.browsers
        for width, _height in plan.sizes
    ]
    present = [
        name
        for name in names
        if (built_dir / name).is_file() and (built_dir / name).stat().st_size > 0
    ]
    if screen_id not in reasons:
        missing = [name for name in names if name not in present]
        if missing:
            return [f"{screen_id}: no Unreachable line and missing {', '.join(missing)}"]
        return []
    problems = []
    if not reasons[screen_id].strip():
        problems.append(f"{screen_id}: empty reason under Unreachable")
    if present:
        problems.append(f"{screen_id}: both an Unreachable line and {len(present)} built PNG(s)")
    return problems


def main() -> int:
    folder = main_checkout() / CONFORM_RELATIVE
    print(folder)
    report = folder / REPORT_NAME
    if not report.is_file():
        print(f"FAIL: missing {report}")
        return 1
    ids = inventory_ids()
    reasons, problems = unreachable_reasons(report)
    problems += [f"Unreachable names unknown id {sid}" for sid in reasons if sid not in ids]
    aliases = inventory_aliases()
    for screen_id in ids:
        problems += id_problems(screen_id, folder / BUILT_DIR_NAME, aliases, reasons)
    for problem in problems:
        print(f"FAIL: {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
