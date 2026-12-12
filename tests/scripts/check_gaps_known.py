"""Check gaps-known.md: every gap of the ui-build closing report has one row with an outcome.

    .venv/bin/python tests/scripts/check_gaps_known.py [report.md]

Without argv the report is gaps-known.md in the design-conformance folder of the main checkout.
Each row of a markdown table is `| gap | outcome | evidence |`. Prints the report checked, then one
FAIL line per problem, and exits 1 when there is any problem.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

from check_unreachable import CONFORM_RELATIVE

REPO_ROOT = Path(__file__).resolve().parents[2]
REPORT_RELATIVE = f"{CONFORM_RELATIVE}/gaps-known.md"
OUTCOMES = ("fixed", "already correct", "superseded by decision", "needs backend")
GAP_IDS = (
    "signin",
    "course-detail",
    "track-detail",
    "tracks-tab",
    "courses-tab",
    "pin",
    "pin-collapsed",
    "card-main",
    "page-changed",
    "exam-result",
    "settings-home",
    "settings-sites",
    "ignored-list",
    "settings-jokes",
    "settings-appearance",
    "signout-confirm",
    "scan-results-390",
    "exam-controls-above-tabs",
    "allowed-sources",
    "track-progress-velocity",
    "course-concept-start",
    "course-exam-start",
    "exam-mode-placement",
    "local-model-start-measure",
    "goal-source-last-viewed",
    "ignored-type-tag",
    "jokes-source",
    "e2e-browser-flow",
)
SECTION_UNAPPROVED = "## Unapproved strings"
CLOSING_PHRASE = "not declared finished"
E2E_FILE = "tests/browser/test_known_gaps_e2e.py"
SIGNIN_PHRASE = "not confirmed silently"
IDENTIFIER = re.compile(r"`([A-Za-z_][A-Za-z0-9_]*)`")
SEPARATOR = re.compile(r"^:?-+:?$")
HEADER_GAP = "Gap"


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


def table_rows(text: str) -> tuple[dict[str, list[str]], list[str]]:
    """Read the table rows: cells by gap, and one problem per repeated or malformed row."""
    rows: dict[str, list[str]] = {}
    problems: list[str] = []
    for line in text.splitlines():
        if not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if all(SEPARATOR.match(cell) for cell in cells) or cells[0] == HEADER_GAP:
            continue
        if len(cells) != 3:
            problems.append(f"row has {len(cells)} cells, want 3: {line}")
        elif cells[0] in rows:
            problems.append(f"{cells[0]}: more than one row")
        else:
            rows[cells[0]] = cells
    return rows, problems


def row_problems(gap: str, cells: list[str]) -> list[str]:
    """Return the problems of one row: its outcome, its named symbol or field, its fixed phrases."""
    _, outcome, evidence = cells
    problems: list[str] = []
    if outcome not in OUTCOMES:
        problems.append(f"{gap}: outcome `{outcome}` is not one of {', '.join(OUTCOMES)}")
    elif outcome == "fixed" and not IDENTIFIER.search(evidence):
        problems.append(f"{gap}: fixed row names no symbol")
    elif outcome == "needs backend" and not IDENTIFIER.search(evidence):
        problems.append(f"{gap}: needs backend row names no field")
    if gap == "signin" and SIGNIN_PHRASE not in evidence:
        problems.append(f"{gap}: row does not say it is {SIGNIN_PHRASE}")
    if gap == "e2e-browser-flow" and E2E_FILE not in evidence:
        problems.append(f"{gap}: row does not name {E2E_FILE}")
    return problems


def main(argv: list[str]) -> int:
    report = Path(argv[1]) if len(argv) > 1 else main_checkout() / REPORT_RELATIVE
    print(report)
    if not report.is_file():
        print(f"FAIL: missing {report}")
        return 1
    text = report.read_text(encoding="utf-8")
    rows, problems = table_rows(text)
    for gap in GAP_IDS:
        if gap not in rows:
            problems.append(f"{gap}: no row")
    for gap, cells in rows.items():
        problems += row_problems(gap, cells)
    if SECTION_UNAPPROVED not in {line.strip() for line in text.splitlines()}:
        problems.append(f"no `{SECTION_UNAPPROVED}` section")
    if CLOSING_PHRASE not in text:
        problems.append(f"no closing line saying the UI is {CLOSING_PHRASE}")
    for problem in problems:
        print(f"FAIL: {problem}")
    if not problems:
        print(f"ok: {len(rows)} rows")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
