"""Check the reference shots in the design-conformance folder of the main checkout.

    .venv/bin/python tests/scripts/check_reference_shots.py

Prints the folder checked and exits 1 when a check fails.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

from check_unreachable import CONFORM_RELATIVE
from shoot_reference import in_prototype

REPO_ROOT = Path(__file__).resolve().parents[2]
FLOATING_IDS = ("pin", "pin-collapsed")
ABSENT_IDS = (
    "failure-pending",
    "em-switch",
    "em-pin",
    "em-unreadable",
    "em-result",
    "em-proposals",
    "em-error",
)
SCHEMES = ("light", "dark")
WIDTHS = (390, 1280)
DECOY_LINE = '  "inline-quiz-pin": {surface: "floating card", title: "Inline quiz pin"}'
POSITIVE_LINE = '  "pin": {surface: "floating card", title: "Safety pin"}'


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


def matcher_problems() -> list[str]:
    """The id matcher must take `pin` from its own line and not from an inline-quiz-pin line."""
    problems = []
    if not in_prototype(POSITIVE_LINE, "pin"):
        problems.append("matcher rejects pin from its own app.js line")
    if in_prototype(DECOY_LINE, "pin"):
        problems.append("matcher accepts pin from an inline-quiz-pin line")
    return problems


def folder_problems(reference: Path) -> list[str]:
    """Return one problem per failed check on the reference folder."""
    problems = []
    for screen_id in FLOATING_IDS:
        for scheme in SCHEMES:
            for width in WIDTHS:
                name = f"{screen_id}-{scheme}-{width}.png"
                if not (reference / name).is_file():
                    problems.append(f"missing shot {name}")
    missing_lines = [
        line
        for line in (reference / "MISSING.md").read_text(encoding="utf-8").splitlines()
        if line.startswith("- ")
    ]
    for screen_id in ABSENT_IDS:
        if not any(line.startswith(f"- {screen_id}:") for line in missing_lines):
            problems.append(f"no MISSING.md line for {screen_id}")
        if any(reference.glob(f"{screen_id}-*.png")):
            problems.append(f"PNG for absent id {screen_id} directly in reference/")
    return problems


def main() -> int:
    folder = main_checkout() / CONFORM_RELATIVE
    print(folder)
    problems = matcher_problems() + folder_problems(folder / "reference")
    for problem in problems:
        print(f"FAIL: {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
