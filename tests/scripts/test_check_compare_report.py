"""check_compare_report.py on temp folders: each FAIL kind, both argument forms, the structure mode.

The checker reads only the folder it is given (main() takes it as a parameter), so no git call and no
real design-conformance folder is touched. Every folder is a TemporaryDirectory removed at the end.
"""

from __future__ import annotations

import importlib.util
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType

import pytest

CHECKER_PATH = Path(__file__).parent / "check_compare_report.py"
MODULE_NAME = "check_compare_report_under_test"
GROUP = "account"
COMPARE_FILE = f"compare-{GROUP}.md"
COMPARED_HEADER = "| screen | reference shot | built shot | verdict | gaps | exists |"
FINAL_HEADER = "| screen | verdict | gaps left |"
STRUCTURE_HEADER = "| screen id | prototype path | build path | same |"
COMPARED_ROWS = (
    (
        "account-signin",
        "reference/account-signin.png",
        "built/account-signin.png",
        "Confirmed",
        "",
        "yes",
    ),
    (
        "account-settings",
        "reference/account-settings.png",
        "built/account-settings.png",
        "Minor",
        "button spacing off by 4px",
        "yes",
    ),
    (
        "account-code",
        "reference/account-code.png",
        "built/account-code.png",
        "needs backend",
        "",
        "yes",
    ),
)
FINAL_ROWS = (
    ("account-signin", "Confirmed", ""),
    ("account-settings", "Minor", "button spacing off by 4px"),
    ("account-code", "needs backend", ""),
)
FIX_LINES = ("- account-settings: button spacing fixed",)


@pytest.fixture
def checker(monkeypatch: pytest.MonkeyPatch) -> Iterator[ModuleType]:
    """Load check_compare_report.py as a module; sys.modules and sys.path are restored."""
    spec = importlib.util.spec_from_file_location(MODULE_NAME, CHECKER_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, MODULE_NAME, module)
    monkeypatch.setattr(sys, "path", list(sys.path))
    spec.loader.exec_module(module)
    yield module


@pytest.fixture
def folder() -> Iterator[Path]:
    """A temp design-conformance folder, removed when the test ends."""
    with tempfile.TemporaryDirectory() as name:
        yield Path(name)


def table_text(header: str, rows: tuple[tuple[str, ...], ...]) -> str:
    """Render a markdown table: the header line, a separator, then one line per row."""
    lines = [header, "|" + "---|" * (header.count("|") - 1)]
    lines += ["| " + " | ".join(row) + " |" for row in rows]
    return "\n".join(lines)


def report_text(
    *,
    compared: tuple[tuple[str, ...], ...] = COMPARED_ROWS,
    fix: tuple[str, ...] | None = FIX_LINES,
    final: tuple[tuple[str, ...], ...] | None = FINAL_ROWS,
    unapproved: bool = True,
) -> str:
    """A compare report; each optional section is left out when its argument is None or False."""
    parts = [f"# Compare {GROUP}", "", "## Compared", "", table_text(COMPARED_HEADER, compared)]
    if unapproved:
        parts += ["", "## Unapproved strings", "", "- none"]
    if fix is not None:
        parts += ["", "## Fix outcome", "", *fix]
    if final is not None:
        parts += ["", "## Final verdicts", "", table_text(FINAL_HEADER, final)]
    return "\n".join(parts) + "\n"


def write_report(folder: Path, text: str) -> None:
    (folder / COMPARE_FILE).write_text(text, encoding="utf-8")


def run(
    checker: ModuleType, folder: Path, argv: list[str], capsys: pytest.CaptureFixture[str]
) -> tuple[int, list[str]]:
    """Run main() on folder; return the exit code and the FAIL lines it printed."""
    code = checker.main(argv, folder=folder)
    fails = [line for line in capsys.readouterr().out.splitlines() if line.startswith("FAIL: ")]
    return code, fails


@pytest.mark.parametrize(
    "argv",
    [["account", "final"], ["--group=account", "--stage=final"]],
    ids=["positional", "options"],
)
def test_full_report_passes_at_final_stage_in_both_argument_forms(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str], argv: list[str]
) -> None:
    write_report(folder, report_text())
    code, fails = run(checker, folder, argv, capsys)
    assert code == 0
    assert fails == []


@pytest.mark.parametrize("stage", ["compared", "fixed", "final"])
def test_full_report_passes_every_stage(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str], stage: str
) -> None:
    write_report(folder, report_text())
    code, fails = run(checker, folder, [GROUP, stage], capsys)
    assert code == 0
    assert fails == []


def test_compared_stage_passes_without_fix_or_final_sections(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, report_text(fix=None, final=None))
    code, fails = run(checker, folder, [GROUP, "compared"], capsys)
    assert code == 0
    assert fails == []


def test_fixed_stage_needs_fix_outcome_section(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, report_text(fix=None, final=None))
    code, fails = run(checker, folder, [GROUP, "fixed"], capsys)
    assert code == 1
    assert fails == ["FAIL: no section ## Fix outcome"]


def test_fixed_stage_needs_a_line_under_fix_outcome(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, report_text(fix=("",), final=None))
    code, fails = run(checker, folder, [GROUP, "fixed"], capsys)
    assert code == 1
    assert fails == ["FAIL: ## Fix outcome has no line"]


def test_final_stage_needs_final_verdicts_section(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, report_text(final=None))
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == [
        "FAIL: no table under ## Final verdicts with header | screen | verdict | gaps left |"
    ]


def test_final_stage_needs_one_row_per_compared_screen(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, report_text(final=FINAL_ROWS[:2]))
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == ["FAIL: no final row for account-code"]


def test_final_stage_rejects_a_row_for_an_unknown_screen(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, report_text(final=(*FINAL_ROWS, ("account-ghost", "Confirmed", ""))))
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == ["FAIL: final row for account-ghost is not in the compared table"]


def test_final_row_with_wrong_cell_count_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    broken = (("account-signin", "Confirmed"), *FINAL_ROWS[1:])
    write_report(folder, report_text(final=broken))
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == [
        "FAIL: final row has 2 cells, want 3: account-signin | Confirmed",
        "FAIL: no final row for account-signin",
    ]


def test_final_verdicts_list_a_screen_twice(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, report_text(final=(FINAL_ROWS[0], *FINAL_ROWS)))
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == ["FAIL: account-signin: listed twice under ## Final verdicts"]


def test_final_verdict_not_in_verdicts_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    broken = (("account-signin", "Fine", ""), *FINAL_ROWS[1:])
    write_report(folder, report_text(final=broken))
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == [
        "FAIL: account-signin: final verdict 'Fine' is not one of " + ", ".join(checker.VERDICTS)
    ]


@pytest.mark.parametrize("verdict", ["Minor", "Major", "Blocker"])
def test_final_gap_verdict_without_gaps_left_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str], verdict: str
) -> None:
    broken = (FINAL_ROWS[0], ("account-settings", verdict, ""), FINAL_ROWS[2])
    write_report(folder, report_text(final=broken))
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == [f"FAIL: account-settings: final verdict {verdict} needs a gaps left cell"]


def test_removed_verdict_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    broken = (
        (
            "account-signin",
            "reference/account-signin.png",
            "built/account-signin.png",
            "",
            "",
            "yes",
        ),
        *COMPARED_ROWS[1:],
    )
    write_report(folder, report_text(compared=broken))
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == [
        "FAIL: account-signin: verdict '' is not one of " + ", ".join(checker.VERDICTS)
    ]


def test_unknown_verdict_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    broken = (
        ("account-signin", "reference/a.png", "built/a.png", "Fine", "", "yes"),
        *COMPARED_ROWS[1:],
    )
    write_report(folder, report_text(compared=broken))
    code, fails = run(checker, folder, [GROUP, "compared"], capsys)
    assert code == 1
    assert len(fails) == 1 and "account-signin: verdict 'Fine'" in fails[0]


@pytest.mark.parametrize("verdict", ["Minor", "Major", "Blocker"])
def test_gap_verdict_without_gaps_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str], verdict: str
) -> None:
    broken = (("account-settings", "reference/s.png", "built/s.png", verdict, "", "yes"),)
    write_report(folder, report_text(compared=broken, final=None))
    code, fails = run(checker, folder, [GROUP, "compared"], capsys)
    assert code == 1
    assert fails == [f"FAIL: account-settings: verdict {verdict} needs a gaps cell"]


def test_compared_row_with_wrong_cell_count_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    broken = (
        ("account-signin", "reference/a.png", "built/a.png", "Confirmed", "yes"),
        *COMPARED_ROWS[1:],
    )
    write_report(folder, report_text(compared=broken, final=None))
    code, fails = run(checker, folder, [GROUP, "compared"], capsys)
    assert code == 1
    assert fails == [
        "FAIL: compared row has 5 cells, want 6: "
        "account-signin | reference/a.png | built/a.png | Confirmed | yes"
    ]


def test_compared_table_lists_a_screen_twice(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, report_text(compared=(COMPARED_ROWS[0], *COMPARED_ROWS), final=None))
    code, fails = run(checker, folder, [GROUP, "compared"], capsys)
    assert code == 1
    assert fails == ["FAIL: account-signin: listed twice in the compared table"]


def test_missing_unapproved_section_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, report_text(unapproved=False))
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == ["FAIL: no section ## Unapproved strings"]


def test_compared_table_with_another_header_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    text = report_text().replace("| screen | reference shot |", "| name | reference shot |", 1)
    write_report(folder, text)
    code, fails = run(checker, folder, [GROUP, "compared"], capsys)
    assert code == 1
    assert fails[0].startswith("FAIL: no compared table with header")


def test_missing_report_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    code, fails = run(checker, folder, [GROUP, "final"], capsys)
    assert code == 1
    assert fails == [f"FAIL: missing {folder / COMPARE_FILE}"]


def test_empty_report_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_report(folder, "\n  \n")
    code, fails = run(checker, folder, [GROUP, "compared"], capsys)
    assert code == 1
    assert fails == [f"FAIL: {folder / COMPARE_FILE} is empty"]


@pytest.mark.parametrize(
    "argv",
    [
        ["--group=nope", "--stage=final"],
        ["account"],
        ["account", "late"],
        ["account", "final", "--stage=compared"],
        ["account", "final", "--group=scan"],
    ],
)
def test_bad_arguments_exit_two(checker: ModuleType, folder: Path, argv: list[str]) -> None:
    with pytest.raises(SystemExit) as caught:
        checker.main(argv, folder=folder)
    assert caught.value.code == 2


def structure_rows(ids: list[str]) -> tuple[tuple[str, ...], ...]:
    """One structure table row per id."""
    return tuple((sid, f"prototype/{sid}", f"build/{sid}", "yes") for sid in ids)


def write_structure(folder: Path, rows: tuple[tuple[str, ...], ...]) -> None:
    """Write a structure report with the given table rows."""
    (folder / "structure.md").write_text(
        f"# Structure\n\n{table_text(STRUCTURE_HEADER, rows)}\n", encoding="utf-8"
    )


def structure_text(ids: list[str], drop: str | None = None) -> str:
    """A structure report with one row per id, except the id named by `drop`."""
    rows = tuple(row for row in structure_rows(ids) if row[0] != drop)
    return f"# Structure\n\n{table_text(STRUCTURE_HEADER, rows)}\n"


@pytest.mark.parametrize("argv", [["structure"], ["--structure=1"]], ids=["word", "option"])
def test_structure_passes_with_every_inventory_id(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str], argv: list[str]
) -> None:
    (folder / "structure.md").write_text(structure_text(checker.inventory_ids()), encoding="utf-8")
    code, fails = run(checker, folder, argv, capsys)
    assert code == 0
    assert fails == []


def test_structure_fails_when_an_inventory_id_has_no_row(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ids = checker.inventory_ids()
    (folder / "structure.md").write_text(structure_text(ids, drop=ids[0]), encoding="utf-8")
    code, fails = run(checker, folder, ["structure"], capsys)
    assert code == 1
    assert fails == [f"FAIL: structure has no row for {ids[0]}"]


def test_structure_row_with_wrong_cell_count_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ids = checker.inventory_ids()
    broken = ((ids[0], f"prototype/{ids[0]}", "yes"), *structure_rows(ids)[1:])
    write_structure(folder, broken)
    code, fails = run(checker, folder, ["structure"], capsys)
    assert code == 1
    assert fails == [
        f"FAIL: structure row has 3 cells, want 4: {ids[0]} | prototype/{ids[0]} | yes",
        f"FAIL: structure has no row for {ids[0]}",
    ]


def test_structure_lists_an_id_twice(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ids = checker.inventory_ids()
    rows = structure_rows(ids)
    write_structure(folder, (rows[0], *rows))
    code, fails = run(checker, folder, ["structure"], capsys)
    assert code == 1
    assert fails == [f"FAIL: structure lists {ids[0]} twice"]


def test_structure_row_for_an_unknown_id_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ids = checker.inventory_ids()
    rows = (("ghost-screen", "prototype/ghost-screen", "build/ghost-screen", "yes"),)
    write_structure(folder, (*rows, *structure_rows(ids)))
    code, fails = run(checker, folder, ["structure"], capsys)
    assert code == 1
    assert fails == ["FAIL: structure row for unknown id ghost-screen"]


def test_missing_structure_file_fails_the_check(
    checker: ModuleType, folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    code, fails = run(checker, folder, ["structure"], capsys)
    assert code == 1
    assert fails == [f"FAIL: missing {folder / 'structure.md'}"]


def test_structure_rejects_a_group_with_the_structure_mode(
    checker: ModuleType, folder: Path
) -> None:
    with pytest.raises(SystemExit) as caught:
        checker.main(["structure", "--group=account"], folder=folder)
    assert caught.value.code == 2
