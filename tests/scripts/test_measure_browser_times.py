"""scripts/dev/measure_browser_times.py: both runs, the table, the n/a rule and --report-only.

The runner and the /proc reader are fakes passed into main(); no check-all.sh run happens here.
Each test uses its own tmp_path, removed by pytest.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from types import ModuleType

import pytest

SCRIPT = Path(__file__).parents[2] / "scripts" / "dev" / "measure_browser_times.py"
LOADAVG = "1.50 1.00 0.75 2/345 6789\n"
MEMINFO = "MemTotal:       16000000 kB\nMemAvailable:    8123456 kB\n"
Calls = list[tuple[tuple[str, ...], dict[str, str]]]
Runner = Callable[[Sequence[str], Mapping[str, str], Path], int]


def _load_module() -> ModuleType:
    """The script loaded by path: scripts/dev is not a package."""
    spec = importlib.util.spec_from_file_location("measure_browser_times", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Registered first: the dataclasses in the script look their module up in sys.modules.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


measure = _load_module()


def _fake_proc(path: str) -> str | None:
    return {measure.LOADAVG_PATH: LOADAVG, measure.MEMINFO_PATH: MEMINFO}.get(path)


def _write_run(
    timing_dir: Path, log: Path, wall: int | None, records: Sequence[Mapping[str, object]]
) -> None:
    """Sample files of one run: the browser_firefox timing records and a log with its step line."""
    job = timing_dir / "browser_firefox"
    job.mkdir(parents=True, exist_ok=True)
    (job / "timings-main.jsonl").write_text(
        "".join(json.dumps(record) + "\n" for record in records), encoding="utf-8"
    )
    lines = ["check-all: step browser_chrome took 4s"]
    if wall is not None:
        lines.append(f"check-all: step browser_firefox took {wall}s")
    log.write_text("\n".join(lines) + "\n", encoding="utf-8")


ALONE_RECORDS = [
    {"case": "t::a", "step": "setup", "seconds": 0.5},
    {"case": "t::a", "step": "call", "seconds": 2.0},
    {"case": "t::a", "step": "launch", "seconds": 1.0},
    {"case": "t::b", "step": "call", "seconds": 3.0},
]
FULL_RECORDS_WITHOUT_LAUNCH = [
    {"case": "t::a", "step": "setup", "seconds": 0.3},
    {"case": "t::a", "step": "call", "seconds": 4.0},
]


def _runner_writing_samples(
    *, red_first: bool = False, full_wall: int | None = 30
) -> tuple[Runner, Calls]:
    """A fake runner: the first run writes ALONE_RECORDS (or is red), the second writes the full sample."""
    calls: Calls = []

    def runner(argv: Sequence[str], env: Mapping[str, str], log: Path) -> int:
        calls.append((tuple(argv), dict(env)))
        timing_dir = Path(env[measure.TIMING_DIR_ENV])
        if red_first and len(calls) == 1:
            log.write_text("CHECK-ALL FAILED at browser_firefox\n", encoding="utf-8")
            return 1
        if len(calls) == 1:
            _write_run(timing_dir, log, wall=12, records=ALONE_RECORDS)
        else:
            _write_run(timing_dir, log, wall=full_wall, records=FULL_RECORDS_WITHOUT_LAUNCH)
        return 0

    return runner, calls


def _cells(out: str, prefix: str) -> tuple[str, str]:
    """The alone and full cells of the table row that starts with prefix, cut at the column widths."""
    line = next(line for line in out.splitlines() if line.startswith(prefix))
    label, cell = measure.LABEL_WIDTH, measure.CELL_WIDTH
    return line[label : label + cell].strip(), line[label + cell : label + 2 * cell].strip()


def test_main_runs_firefox_alone_then_full_each_with_its_own_timing_dir(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    runner, calls = _runner_writing_samples()

    code = measure.main([str(tmp_path)], runner=runner, read_proc=_fake_proc)

    assert code == 0
    assert [argv for argv, _ in calls] == [("--browser",), ()]
    assert calls[0][1][measure.TIMING_DIR_ENV] == str(tmp_path / "alone" / "timing")
    assert calls[1][1][measure.TIMING_DIR_ENV] == str(tmp_path / "full" / "timing")
    out = capsys.readouterr().out
    assert _cells(out, "load before") == ("1.5", "1.5")
    assert _cells(out, "MemAvailable before kB") == ("8123456", "8123456")


def test_table_shows_wall_cases_and_per_step_totals_side_by_side(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    runner, _ = _runner_writing_samples()
    measure.main([str(tmp_path)], runner=runner, read_proc=_fake_proc)
    out = capsys.readouterr().out
    assert _cells(out, "browser_firefox wall s") == ("12", "30")
    assert _cells(out, "browser_firefox cases") == ("2", "1")
    assert _cells(out, "step call") == ("5.0s (2)", "4.0s (1)")
    assert _cells(out, "step setup") == ("0.5s (1)", "0.3s (1)")


def test_red_first_run_is_reported_and_the_full_run_still_goes_on(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    runner, calls = _runner_writing_samples(red_first=True)

    code = measure.main([str(tmp_path)], runner=runner, read_proc=_fake_proc)

    assert len(calls) == 2, "the full run must still start after a red first run"
    assert code == 1
    captured = capsys.readouterr()
    assert "red run: alone" in captured.err
    assert _cells(captured.out, "exit code") == ("1", "0")
    assert _cells(captured.out, "browser_firefox wall s") == ("n/a", "30")


def test_missing_step_in_a_run_prints_na_not_zero(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    runner, _ = _runner_writing_samples()
    measure.main([str(tmp_path)], runner=runner, read_proc=_fake_proc)
    out = capsys.readouterr().out
    assert _cells(out, "step launch") == ("1.0s (1)", "n/a")
    assert "0.0s (0)" not in out


def test_missing_wall_line_prints_na_for_that_run(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    runner, _ = _runner_writing_samples(full_wall=None)
    measure.main([str(tmp_path)], runner=runner, read_proc=_fake_proc)
    out = capsys.readouterr().out
    assert _cells(out, "browser_firefox wall s") == ("12", "n/a")


def test_report_only_reprints_the_table_without_running(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    runner, _ = _runner_writing_samples()
    measure.main([str(tmp_path)], runner=runner, read_proc=_fake_proc)
    first = capsys.readouterr().out

    def no_run(argv: Sequence[str], env: Mapping[str, str], log: Path) -> int:
        raise AssertionError("--report-only must not run a check")

    code = measure.main([str(tmp_path), "--report-only"], runner=no_run, read_proc=_fake_proc)

    assert code == 0
    assert capsys.readouterr().out == first


def test_default_runner_and_readers_run_nothing_and_print_na(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    code = measure.main([str(tmp_path)])
    out = capsys.readouterr().out
    assert code == 0
    assert _cells(out, "load before") == ("n/a", "n/a")
    assert not (tmp_path / "alone" / measure.LOG_NAME).exists()


@pytest.mark.parametrize(
    ("text", "expected"),
    [(LOADAVG, 1.5), (None, None), ("", None), ("x\n", None)],
    ids=["sample", "missing", "empty", "malformed"],
)
def test_parse_loadavg_returns_the_first_field_or_none(
    text: str | None, expected: float | None
) -> None:
    assert measure.parse_loadavg(text) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [(MEMINFO, 8123456), (None, None), ("MemTotal: 1 kB\n", None)],
    ids=["sample", "missing", "no-field"],
)
def test_parse_mem_available_reads_the_kb_field_or_none(
    text: str | None, expected: int | None
) -> None:
    assert measure.parse_mem_available(text) == expected


def test_truncated_timing_line_is_skipped_and_a_run_with_only_one_reads_as_na(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    runner, _ = _runner_writing_samples()
    measure.main([str(tmp_path)], runner=runner, read_proc=_fake_proc)
    capsys.readouterr()
    full_file = tmp_path / measure.FULL / measure.TIMING_SUBDIR / measure.FIREFOX_JOB
    (full_file / "timings-main.jsonl").write_text('{"case": "t::a", "st', encoding="utf-8")
    code = measure.main([str(tmp_path), "--report-only"], runner=runner, read_proc=_fake_proc)
    out = capsys.readouterr().out
    assert code == 0
    assert _cells(out, "browser_firefox cases") == ("2", "n/a")
    assert _cells(out, "step call s (n)") == ("5.0s (2)", "n/a")
    assert _cells(out, "browser_firefox wall s") == ("12", "30")


def test_report_only_without_a_summary_exits_2_with_one_stderr_line(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    code = measure.main([str(tmp_path), "--report-only"], runner=_runner_writing_samples()[0])
    captured = capsys.readouterr()
    assert code == 2
    assert captured.out == ""
    assert len(captured.err.splitlines()) == 1
    assert measure.SUMMARY_NAME in captured.err
    assert "Traceback" not in captured.err


def test_reused_output_directory_exits_2_and_runs_nothing(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    runner, calls = _runner_writing_samples()
    measure.main([str(tmp_path)], runner=runner, read_proc=_fake_proc)
    capsys.readouterr()

    code = measure.main([str(tmp_path)], runner=runner, read_proc=_fake_proc)

    captured = capsys.readouterr()
    assert code == 2
    assert len(calls) == 2, "no run may start on a used directory"
    assert captured.out == ""
    assert len(captured.err.splitlines()) == 1
    assert str(tmp_path / measure.ALONE / measure.TIMING_SUBDIR) in captured.err


def test_relative_output_directory_reaches_the_runs_as_an_absolute_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    runner, calls = _runner_writing_samples()

    measure.main(["out"], runner=runner, read_proc=_fake_proc)

    timing_dirs = [env[measure.TIMING_DIR_ENV] for _, env in calls]
    assert timing_dirs == [
        str(tmp_path.resolve() / "out" / label / measure.TIMING_SUBDIR) for label, _ in measure.RUNS
    ]


@pytest.mark.parametrize(
    "text",
    ['{"runs": [', "{}", '{"runs": [{"foreign": 1}]}'],
    ids=["truncated", "no-runs", "foreign"],
)
def test_report_only_with_a_bad_summary_exits_2_with_one_stderr_line(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], text: str
) -> None:
    (tmp_path / measure.SUMMARY_NAME).write_text(text, encoding="utf-8")

    code = measure.main([str(tmp_path), "--report-only"])

    captured = capsys.readouterr()
    assert code == 2
    assert captured.out == ""
    assert len(captured.err.splitlines()) == 1


def test_step_outside_a_test_is_timed_but_is_not_a_case() -> None:
    records = [
        measure.TimingRecord(measure.NO_CASE, "launch", 1.0),
        measure.TimingRecord("t::a", "call", 2.0),
    ]

    timings = measure.summarise(None, records)

    assert timings.cases == 1
    assert timings.steps["launch"] == (1.0, 1)
