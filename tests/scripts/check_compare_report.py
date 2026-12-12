"""Check one compare report, or the structure report, in the design-conformance folder of the main checkout.

    .venv/bin/python tests/scripts/check_compare_report.py GROUP STAGE
    .venv/bin/python tests/scripts/check_compare_report.py --group=GROUP --stage=STAGE
    .venv/bin/python tests/scripts/check_compare_report.py structure
    .venv/bin/python tests/scripts/check_compare_report.py --structure=1

GROUP is one of GROUPS, STAGE is one of STAGES. The file read is compare-GROUP.md, or structure.md in
the structure mode. Prints the folder checked, then one FAIL line per problem, and exits 1 when there is
any problem. Exits 2 on bad arguments.

Tables are matched by their exact header row. Verdicts are the exact words of VERDICTS.
"""

from __future__ import annotations

import argparse
from collections.abc import Sequence
from pathlib import Path

from check_unreachable import CONFORM_RELATIVE, inventory_ids, main_checkout

GROUPS = ("account", "scan", "lists", "study", "tracks", "overlay")
STAGES = ("compared", "fixed", "final")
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
GAP_VERDICTS = ("Minor", "Major", "Blocker")
STRUCTURE_NAME = "structure.md"
COMPARE_NAME = "compare-{group}.md"
COMPARED_HEADER = ("screen", "reference shot", "built shot", "verdict", "gaps", "exists")
FINAL_HEADER = ("screen", "verdict", "gaps left")
STRUCTURE_HEADER = ("screen id", "prototype path", "build path", "same")
UNAPPROVED_HEADING = "Unapproved strings"
FIX_HEADING = "Fix outcome"
FINAL_HEADING = "Final verdicts"


def sections(text: str) -> dict[str, list[str]]:
    """Map each `## ` heading (text after the marker, stripped) to the lines under it."""
    found: dict[str, list[str]] = {}
    body: list[str] | None = None
    for line in text.splitlines():
        if line.startswith("## "):
            body = found.setdefault(line[3:].strip(), [])
        elif body is not None:
            body.append(line)
    return found


def table_rows(lines: Sequence[str], header: tuple[str, ...]) -> list[list[str]] | None:
    """Return the body rows of the first markdown table whose header row is `header`, or None.

    Cells are stripped. The `|---|` separator row is skipped; a row with an empty cell is kept.
    """
    block: list[list[str]] = []
    for line in [*lines, ""]:
        stripped = line.strip()
        if stripped.startswith("|"):
            cells = [cell.strip() for cell in stripped.strip("|").split("|")]
            if not all(cell and set(cell) <= set("-: ") for cell in cells):
                block.append(cells)
            continue
        if block and block[0] == list(header):
            return block[1:]
        block = []
    return None


def compared_problems(rows: list[list[str]]) -> list[str]:
    """Problems of the compared table rows: cell count, duplicate screens, verdict, gaps."""
    problems: list[str] = []
    screens: list[str] = []
    for cells in rows:
        if len(cells) != len(COMPARED_HEADER):
            problems.append(
                f"compared row has {len(cells)} cells, want {len(COMPARED_HEADER)}: {' | '.join(cells)}"
            )
            continue
        screen, verdict, gaps = cells[0], cells[3], cells[4]
        if screen in screens:
            problems.append(f"{screen}: listed twice in the compared table")
        screens.append(screen)
        if verdict not in VERDICTS:
            problems.append(f"{screen}: verdict {verdict!r} is not one of {', '.join(VERDICTS)}")
        elif verdict in GAP_VERDICTS and not gaps:
            problems.append(f"{screen}: verdict {verdict} needs a gaps cell")
    return problems


def final_problems(final_lines: Sequence[str], compared_screens: list[str]) -> list[str]:
    """Problems of the final verdicts table: one row per compared screen, nothing else."""
    rows = table_rows(final_lines, FINAL_HEADER)
    if rows is None:
        return [f"no table under ## {FINAL_HEADING} with header | screen | verdict | gaps left |"]
    problems: list[str] = []
    screens: list[str] = []
    for cells in rows:
        if len(cells) != len(FINAL_HEADER):
            problems.append(
                f"final row has {len(cells)} cells, want {len(FINAL_HEADER)}: {' | '.join(cells)}"
            )
            continue
        screen, verdict, gaps = cells
        if screen in screens:
            problems.append(f"{screen}: listed twice under ## {FINAL_HEADING}")
        screens.append(screen)
        if verdict not in VERDICTS:
            problems.append(
                f"{screen}: final verdict {verdict!r} is not one of {', '.join(VERDICTS)}"
            )
        elif verdict in GAP_VERDICTS and not gaps:
            problems.append(f"{screen}: final verdict {verdict} needs a gaps left cell")
    problems += [
        f"no final row for {screen}" for screen in compared_screens if screen not in screens
    ]
    problems += [
        f"final row for {screen} is not in the compared table"
        for screen in screens
        if screen not in compared_screens
    ]
    return problems


def compare_problems(text: str, stage: str) -> list[str]:
    """Problems of compare-GROUP.md at STAGE; each stage adds one check to the one before."""
    body = sections(text)
    rows = table_rows(text.splitlines(), COMPARED_HEADER)
    problems: list[str] = []
    if rows is None:
        problems.append(
            "no compared table with header | screen | reference shot | built shot | verdict | gaps | exists |"
        )
        rows = []
    problems += compared_problems(rows)
    if UNAPPROVED_HEADING not in body:
        problems.append(f"no section ## {UNAPPROVED_HEADING}")
    if stage in ("fixed", "final"):
        if FIX_HEADING not in body:
            problems.append(f"no section ## {FIX_HEADING}")
        elif not any(line.strip() for line in body[FIX_HEADING]):
            problems.append(f"## {FIX_HEADING} has no line")
    if stage == "final":
        compared_screens = [cells[0] for cells in rows if len(cells) == len(COMPARED_HEADER)]
        problems += final_problems(body.get(FINAL_HEADING, []), compared_screens)
    return problems


def structure_problems(text: str, ids: Sequence[str]) -> list[str]:
    """Problems of structure.md: one row per inventory id, no unknown or repeated id."""
    rows = table_rows(text.splitlines(), STRUCTURE_HEADER)
    if rows is None:
        return ["no structure table with header | screen id | prototype path | build path | same |"]
    problems: list[str] = []
    listed: list[str] = []
    for cells in rows:
        if len(cells) != len(STRUCTURE_HEADER):
            problems.append(
                f"structure row has {len(cells)} cells, want {len(STRUCTURE_HEADER)}: {' | '.join(cells)}"
            )
            continue
        if cells[0] in listed:
            problems.append(f"structure lists {cells[0]} twice")
        listed.append(cells[0])
    problems += [f"structure has no row for {sid}" for sid in ids if sid not in listed]
    problems += [f"structure row for unknown id {sid}" for sid in listed if sid not in ids]
    return problems


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="check_compare_report.py")
    parser.add_argument("words", nargs="*", metavar="GROUP STAGE|structure")
    parser.add_argument("--group", choices=GROUPS, help="group of the compare report")
    parser.add_argument("--stage", choices=STAGES, help="stage the report must have reached")
    parser.add_argument("--structure", choices=["1"], help="check structure.md instead of a group")
    return parser


def target_of(
    args: argparse.Namespace, parser: argparse.ArgumentParser
) -> tuple[str | None, str | None]:
    """Return (group, stage) of the report, or (None, None) for the structure mode."""
    if args.words == ["structure"] or args.structure:
        if args.words not in ([], ["structure"]) or args.group or args.stage:
            parser.error("the structure mode takes no group or stage")
        return None, None
    if args.words:
        if len(args.words) != 2:
            parser.error("give GROUP STAGE, or structure")
        if args.group or args.stage:
            parser.error("give GROUP STAGE as words, or --group and --stage, not both")
        group, stage = args.words
    else:
        group, stage = args.group, args.stage
    if group not in GROUPS:
        parser.error(f"group must be one of {', '.join(GROUPS)}")
    if stage not in STAGES:
        parser.error(f"stage must be one of {', '.join(STAGES)}")
    return group, stage


def main(argv: Sequence[str] | None = None, folder: Path | None = None) -> int:
    """Check the report. `folder` defaults to the design-conformance folder of the main checkout."""
    parser = build_parser()
    group, stage = target_of(parser.parse_args(argv), parser)
    if folder is None:
        folder = main_checkout() / CONFORM_RELATIVE
    print(folder)
    path = folder / (STRUCTURE_NAME if group is None else COMPARE_NAME.format(group=group))
    if not path.is_file():
        print(f"FAIL: missing {path}")
        return 1
    text = path.read_text(encoding="utf-8")
    if not text.strip():
        print(f"FAIL: {path} is empty")
        return 1
    if group is None:
        problems = structure_problems(text, inventory_ids())
    else:
        problems = compare_problems(text, stage or "")
    for problem in problems:
        print(f"FAIL: {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
