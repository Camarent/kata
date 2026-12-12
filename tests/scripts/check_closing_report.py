"""Check closing-report.md: one row per screen of the inventory, verdicts that match the compare reports.

    .venv/bin/python tests/scripts/check_closing_report.py [report.md]

Without argv the report is closing-report.md in the design-conformance folder of the main checkout.
Each screen row has the columns of ROW_HEADER. The verdict must equal the Final verdicts row of its
compare report (so a row cannot say Confirmed where the compare report does not). Prints the report
checked, then one FAIL line per problem, and exits 1 when there is any problem.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

from check_unreachable import CONFORM_RELATIVE

REPO_ROOT = Path(__file__).resolve().parents[2]
REPORT_NAME = "closing-report.md"
GAPS_NAME = "gaps-known.md"
UNREACHABLE_NAME = "unreachable.md"
INVENTORY_RELATIVE = "extension/tests/fixtures/screen-inventory.json"
GROUPS = ("account", "scan", "lists", "study", "tracks", "overlay")
VERDICTS = (
    "Confirmed",
    "Minor",
    "Major",
    "Blocker",
    "Unreachable",
    "Superseded",
    "needs backend",
    "No reference",
)
ROW_HEADER = "| screen | reference shot | built shot | verdict | light | dark | 1280 | 390 | note |"
SHOT_STATES = ("compared", "built only")
DARK_COLUMN = "dark"
NOT_APPLICABLE = "n/a:"
SECTION_UNAPPROVED = "## Unapproved strings"
SECTION_OPEN = "## Open rows"
SECTION_NEEDS_BACKEND = "## Needs backend"
SUMMARY_PREFIX = "Verdict counts: "
OPEN_PHRASE = "The UI is not declared finished"
DONE_PHRASE = "The UI is finished."
REFERENCE_DIRNAME = "reference"
CELL_COUNT = 9
NO_390_REFERENCE = "no 390 reference shot"
NO_DARK_REFERENCE = "no reference exists"
VERDICT_ROW = re.compile(r"^\| ([a-z0-9-]+) \| ([^|]+?) \| ")
NEEDS_BACKEND_ROW = re.compile(r"^\| ([a-z0-9-]+) \| needs backend \|", re.MULTILINE)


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


def read_text_or_fail(path: Path, problems: list[str]) -> str:
    """Return the text of one input, or record a problem and return an empty text."""
    if not path.is_file():
        problems.append(f"missing {path}")
        return ""
    return path.read_text(encoding="utf-8")


def section_lines(text: str, heading: str) -> list[str]:
    """Return the lines under one `## ` heading, up to the next `## ` heading."""
    lines = text.splitlines()
    if heading not in lines:
        return []
    body: list[str] = []
    for line in lines[lines.index(heading) + 1 :]:
        if line.startswith("## "):
            break
        body.append(line)
    return body


def final_verdicts(text: str) -> dict[str, str]:
    """Return the verdict of each screen in the Final verdicts section of one compare report."""
    verdicts: dict[str, str] = {}
    for line in section_lines(text, "## Final verdicts"):
        match = VERDICT_ROW.match(line)
        if match:
            verdicts[match.group(1)] = match.group(2)
    return verdicts


def unapproved_bullets(text: str) -> list[str]:
    """Return the bullets of the Unapproved strings section of one compare report."""
    return [
        line[2:].strip()
        for line in section_lines(text, SECTION_UNAPPROVED)
        if line.startswith("- ")
    ]


def shot_cell_ok(column: str, cell: str) -> bool:
    """Return True when a light, dark, 1280 or 390 cell says compared, n/a with a reason, or built only in dark."""
    if cell.startswith(NOT_APPLICABLE):
        return bool(cell[len(NOT_APPLICABLE) :].strip())
    states = SHOT_STATES if column == DARK_COLUMN else (SHOT_STATES[0],)
    return cell.startswith(states)


def row_problems(
    screen: str, cells: list[str], compare_verdict: str | None, reference_dir: Path
) -> list[str]:
    """Return the problems of one screen row: its shot names, shot cells, verdict and note."""
    if len(cells) != CELL_COUNT:
        return [f"{screen}: row has {len(cells)} cells, want {CELL_COUNT}"]
    _, reference, built, verdict, light, dark, cell_1280, cell_390, note = cells
    problems: list[str] = []
    if not reference:
        problems.append(f"{screen}: no reference shot name")
    if not built:
        problems.append(f"{screen}: no built shot name")
    if built == "none" and not note:
        problems.append(f"{screen}: no built shot and no reason in note")
    if verdict not in VERDICTS:
        problems.append(f"{screen}: verdict `{verdict}` is not one of {', '.join(VERDICTS)}")
    if compare_verdict is None:
        problems.append(f"{screen}: no Final verdicts row in the compare reports")
    elif verdict != compare_verdict:
        problems.append(
            f"{screen}: verdict {verdict} but its compare Final verdicts row says {compare_verdict}"
        )
    for name, cell in (("light", light), ("dark", dark), ("1280", cell_1280), ("390", cell_390)):
        if not shot_cell_ok(name, cell):
            problems.append(
                f"{screen}: {name} cell `{cell}` is not compared, built only (dark only), or n/a: reason"
            )
    if NO_390_REFERENCE in cell_390 and (reference_dir / f"{screen}-light-390.png").is_file():
        problems.append(
            f"{screen}: 390 cell says `{NO_390_REFERENCE}` but the 390 reference shot exists"
        )
    if NO_DARK_REFERENCE in dark and (reference_dir / f"{screen}-dark-1280.png").is_file():
        problems.append(
            f"{screen}: dark cell says `{NO_DARK_REFERENCE}` but the dark reference shot exists"
        )
    return problems


def report_rows(text: str, problems: list[str]) -> dict[str, list[str]]:
    """Return the cells of each screen row of the report; record a problem for a repeated row."""
    if ROW_HEADER not in text.splitlines():
        problems.append(f"no header row `{ROW_HEADER}`")
    rows: dict[str, list[str]] = {}
    for line in text.splitlines():
        if not line.startswith("| ") or line == ROW_HEADER:
            continue
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if cells[0] in rows:
            problems.append(f"{cells[0]}: more than one row")
        rows[cells[0]] = cells
    return rows


def summary_problems(text: str, rows: dict[str, list[str]]) -> list[str]:
    """Return the problems of the verdict count line: missing, or not equal to the rows per verdict."""
    line = next((item for item in text.splitlines() if item.startswith(SUMMARY_PREFIX)), None)
    if line is None:
        return [f"no summary line starting `{SUMMARY_PREFIX}`"]
    claimed: dict[str, str] = {}
    for item in line[len(SUMMARY_PREFIX) :].rstrip(".").split("; "):
        name, _, number = item.rpartition(" ")
        claimed[name] = number
    actual = Counter(cells[3] for cells in rows.values() if len(cells) == CELL_COUNT)
    return [
        f"summary counts {verdict} {claimed.get(verdict)}, rows have {actual.get(verdict, 0)}"
        for verdict in VERDICTS
        if claimed.get(verdict) != str(actual.get(verdict, 0))
    ]


def finish_problems(text: str, rows: dict[str, list[str]]) -> list[str]:
    """Return the problems of the finished statement and the Open rows list."""
    open_rows = [
        screen
        for screen, cells in rows.items()
        if len(cells) == CELL_COUNT and cells[3] != "Confirmed"
    ]
    if not open_rows:
        problems = [] if DONE_PHRASE in text else [f"every row Confirmed but no `{DONE_PHRASE}`"]
        if OPEN_PHRASE in text:
            problems.append(f"every row Confirmed but the report says `{OPEN_PHRASE}`")
        return problems
    problems = [] if OPEN_PHRASE in text else [f"open rows but no `{OPEN_PHRASE}`"]
    if DONE_PHRASE in text:
        problems.append(f"open rows but report says `{DONE_PHRASE}`")
    listed = section_lines(text, SECTION_OPEN)
    for screen in open_rows:
        if not any(line.startswith(f"- {screen}:") for line in listed):
            problems.append(f"{screen}: open row not listed under `{SECTION_OPEN}`")
    return problems


def needs_backend_problems(text: str, gaps_text: str) -> list[str]:
    """Return one problem per needs-backend row of gaps-known.md that the report does not list."""
    listed = section_lines(text, SECTION_NEEDS_BACKEND)
    return [
        f"needs-backend field of {gap} in gaps-known.md not listed under `{SECTION_NEEDS_BACKEND}`"
        for gap in NEEDS_BACKEND_ROW.findall(gaps_text)
        if not any(line.startswith(f"- {gap}:") for line in listed)
    ]


def unreachable_problems(rows: dict[str, list[str]], unreachable_text: str) -> list[str]:
    """Return one problem per Unreachable row whose screen unreachable.md does not name."""
    return [
        f"{screen}: Unreachable row but unreachable.md does not name it"
        for screen, cells in rows.items()
        if len(cells) == CELL_COUNT
        and cells[3] == "Unreachable"
        and f"- {screen}:" not in unreachable_text
    ]


def unapproved_problems(text: str, bullets: list[str]) -> list[str]:
    """Return the problems of the closing section: last heading, and each compare string merged in."""
    headings = [line for line in text.splitlines() if line.startswith("## ")]
    problems: list[str] = []
    if not headings or headings[-1] != SECTION_UNAPPROVED:
        problems.append(f"report does not end with `{SECTION_UNAPPROVED}`")
    merged = "\n".join(section_lines(text, SECTION_UNAPPROVED))
    problems += [
        f"unapproved string not merged: {bullet}" for bullet in bullets if bullet not in merged
    ]
    return problems


def main(argv: list[str]) -> int:
    design = main_checkout() / CONFORM_RELATIVE
    report = Path(argv[1]) if len(argv) > 1 else design / REPORT_NAME
    print(report)
    if not report.is_file():
        print(f"FAIL: missing {report}")
        return 1
    problems: list[str] = []
    text = report.read_text(encoding="utf-8")
    inventory = json.loads((REPO_ROOT / INVENTORY_RELATIVE).read_text(encoding="utf-8"))
    screens = [entry["id"] for entry in inventory]
    verdicts: dict[str, str] = {}
    bullets: list[str] = []
    for group in GROUPS:
        compare_text = read_text_or_fail(design / f"compare-{group}.md", problems)
        verdicts.update(final_verdicts(compare_text))
        bullets += unapproved_bullets(compare_text)
    gaps_text = read_text_or_fail(design / GAPS_NAME, problems)
    unreachable_text = read_text_or_fail(design / UNREACHABLE_NAME, problems)
    reference_dir = report.parent / REFERENCE_DIRNAME
    rows = report_rows(text, problems)
    for screen in screens:
        if screen not in rows:
            problems.append(f"{screen}: no row")
    for screen, cells in rows.items():
        if screen not in screens:
            problems.append(f"{screen}: row for a screen not in {INVENTORY_RELATIVE}")
        else:
            problems += row_problems(screen, cells, verdicts.get(screen), reference_dir)
    problems += summary_problems(text, rows)
    problems += finish_problems(text, rows)
    problems += needs_backend_problems(text, gaps_text)
    problems += unreachable_problems(rows, unreachable_text)
    problems += unapproved_problems(text, bullets)
    for problem in problems:
        print(f"FAIL: {problem}")
    if not problems:
        print(f"ok: {len(rows)} rows")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
