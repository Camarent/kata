"""Compare the browser job run alone with the same job in the full run.

Runs check-all.sh --browser (the Firefox job runs first and alone), then check-all.sh (full). Each run
gets its own KATA_BROWSER_TIMING_DIR and a log file under the output directory. Before and after each run
the load average and MemAvailable are read. A red run is reported and the script goes on.

Then it prints, for the browser_firefox job, side by side for both runs: the wall seconds from its
"check-all: step" line, the case count, and the total seconds and count per step. Missing data prints n/a.

Usage: measure_browser_times.py OUTPUT_DIR                run both, then print the table
       measure_browser_times.py OUTPUT_DIR --report-only  print the table of an earlier run, run nothing
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
CHECK_ALL = "scripts/dev/check-all.sh"
BROWSER_MODE = "--browser"
TIMING_DIR_ENV = "KATA_BROWSER_TIMING_DIR"
FIREFOX_JOB = "browser_firefox"
ALONE = "alone"
FULL = "full"
# Each run: its label and the check-all.sh arguments.
RUNS: tuple[tuple[str, tuple[str, ...]], ...] = ((ALONE, (BROWSER_MODE,)), (FULL, ()))
LOADAVG_PATH = "/proc/loadavg"
MEMINFO_PATH = "/proc/meminfo"
SUMMARY_NAME = "summary.json"
TIMING_SUBDIR = "timing"
LOG_NAME = "run.log"
NOT_AVAILABLE = "n/a"
# The case name tests/browser/timing.py writes for a step timed outside any test.
NO_CASE = "session"
LABEL_WIDTH = 26
CELL_WIDTH = 22
# Pytest phases, then the reset and launch steps of tests/browser. A step seen only in the data is added.
KNOWN_STEPS: tuple[str, ...] = (
    "setup",
    "call",
    "teardown",
    "clear_extension_storage",
    "clear_page_origins",
    "close_side_panel",
    "close_tabs",
    "new_tab",
    "set_window_size",
    "tab_origins",
    "launch",
    "quit",
)
WALL_LINE = re.compile(rf"^check-all: step {FIREFOX_JOB} took (\d+)s$", re.MULTILINE)
MEM_AVAILABLE = re.compile(r"^MemAvailable:\s+(\d+) kB$", re.MULTILINE)

Runner = Callable[[Sequence[str], Mapping[str, str], Path], int]
ProcReader = Callable[[str], str | None]


@dataclass(frozen=True, slots=True)
class RunRecord:
    """One run: exit code, and load average and MemAvailable (kB) before and after it."""

    label: str
    exit_code: int
    load_before: float | None
    load_after: float | None
    mem_before_kb: int | None
    mem_after_kb: int | None


@dataclass(frozen=True, slots=True)
class TimingRecord:
    """One line of a browser timing file: the case node id, the step name and its seconds."""

    case: str
    step: str
    seconds: float


@dataclass(frozen=True, slots=True)
class RunTimings:
    """The browser_firefox numbers of one run: wall seconds, case count, and per step (seconds, count)."""

    wall: int | None
    cases: int | None
    steps: dict[str, tuple[float, int]]


def run_nothing(argv: Sequence[str], env: Mapping[str, str], log: Path) -> int:
    """Default runner: runs nothing, writes no log, returns 0. The table then shows n/a."""
    return 0


def read_nothing(path: str) -> str | None:
    """Default /proc reader: returns None, so the sample is n/a."""
    return None


def read_real_proc(path: str) -> str | None:
    """Read a /proc file; None when it cannot be read (not Linux, or no permission)."""
    try:
        return Path(path).read_text(encoding="utf-8")
    except OSError:
        return None


def run_check_all(argv: Sequence[str], env: Mapping[str, str], log: Path) -> int:
    """Run check-all.sh from the repo root with env added; its output goes to log. Returns the exit code."""
    with log.open("w", encoding="utf-8") as handle:
        completed = subprocess.run(
            ["bash", str(REPO_ROOT / CHECK_ALL), *argv],
            cwd=REPO_ROOT,
            env={**os.environ, **env},
            stdout=handle,
            stderr=subprocess.STDOUT,
            check=False,
        )
    return completed.returncode


def parse_loadavg(text: str | None) -> float | None:
    """The 1-minute load average from /proc/loadavg text; None when missing or malformed."""
    if not text:
        return None
    try:
        return float(text.split()[0])
    except (IndexError, ValueError):
        return None


def parse_mem_available(text: str | None) -> int | None:
    """MemAvailable in kB from /proc/meminfo text; None when missing or malformed."""
    if not text:
        return None
    match = MEM_AVAILABLE.search(text)
    return int(match.group(1)) if match else None


def _sample(read_proc: ProcReader) -> tuple[float | None, int | None]:
    return parse_loadavg(read_proc(LOADAVG_PATH)), parse_mem_available(read_proc(MEMINFO_PATH))


def measure(out_dir: Path, runner: Runner, read_proc: ProcReader) -> list[RunRecord]:
    """Run both checks, each with its own timing dir and log, and return one record per run."""
    records: list[RunRecord] = []
    for label, mode_args in RUNS:
        run_dir = out_dir / label
        run_dir.mkdir(parents=True, exist_ok=True)
        load_before, mem_before = _sample(read_proc)
        exit_code = runner(
            list(mode_args),
            {TIMING_DIR_ENV: str(run_dir / TIMING_SUBDIR)},
            run_dir / LOG_NAME,
        )
        load_after, mem_after = _sample(read_proc)
        records.append(RunRecord(label, exit_code, load_before, load_after, mem_before, mem_after))
    return records


def wall_seconds(log_text: str | None) -> int | None:
    """Seconds from the browser_firefox "check-all: step" line of a run log; None when absent."""
    if not log_text:
        return None
    match = WALL_LINE.search(log_text)
    return int(match.group(1)) if match else None


def parse_timing_line(line: str) -> TimingRecord | None:
    """One record of a timing file; None for a blank, truncated or malformed line (a run killed mid-write)."""
    try:
        row = json.loads(line)
        return TimingRecord(str(row["case"]), str(row["step"]), float(row["seconds"]))
    except (ValueError, KeyError, TypeError):
        return None


def read_timing_records(timing_dir: Path) -> list[TimingRecord]:
    """Every readable record of the browser_firefox timing files under timing_dir; [] when none exist."""
    records: list[TimingRecord] = []
    for path in sorted((timing_dir / FIREFOX_JOB).glob("timings-*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            record = parse_timing_line(line) if line.strip() else None
            if record is not None:
                records.append(record)
    return records


def summarise(wall: int | None, records: Sequence[TimingRecord]) -> RunTimings:
    """Fold one run's timing records into the case count and per-step (seconds, count) totals."""
    if not records:
        return RunTimings(wall, None, {})
    totals: dict[str, tuple[float, int]] = {}
    for record in records:
        seconds, count = totals.get(record.step, (0.0, 0))
        totals[record.step] = (seconds + record.seconds, count + 1)
    cases = {record.case for record in records} - {NO_CASE}
    return RunTimings(wall, len(cases), totals)


def timings_for_run(out_dir: Path, label: str) -> RunTimings:
    """The table numbers of one run, read from its log and timing dir; missing data stays None."""
    log_path = out_dir / label / LOG_NAME
    log_text = log_path.read_text(encoding="utf-8") if log_path.is_file() else None
    records = read_timing_records(out_dir / label / TIMING_SUBDIR)
    return summarise(wall_seconds(log_text), records)


def _step_order(timings: Sequence[RunTimings]) -> list[str]:
    seen = {step for run in timings for step in run.steps}
    return list(KNOWN_STEPS) + sorted(seen - set(KNOWN_STEPS))


def _value(value: object) -> str:
    return NOT_AVAILABLE if value is None else str(value)


def _step_value(pair: tuple[float, int] | None) -> str:
    if pair is None:
        return NOT_AVAILABLE
    seconds, count = pair
    return f"{seconds:.1f}s ({count})"


def _row(name: str, cells: Sequence[str]) -> str:
    return f"{name:<{LABEL_WIDTH}}{cells[0]:<{CELL_WIDTH}}{cells[1]:<{CELL_WIDTH}}"


def format_table(out_dir: Path, records: Sequence[RunRecord]) -> list[str]:
    """Side-by-side table: exit codes, load and memory, then the browser_firefox numbers per run."""
    by_label = {record.label: record for record in records}
    timings = [timings_for_run(out_dir, label) for label, _ in RUNS]

    def per_run(pick: Callable[[str], object]) -> list[str]:
        return [_value(pick(label)) for label, _ in RUNS]

    def record_value(label: str, field: str) -> object:
        record = by_label.get(label)
        return None if record is None else getattr(record, field)

    lines = [f"browser timing in {out_dir}", _row("", [ALONE, FULL])]
    lines.append(_row("exit code", per_run(lambda label: record_value(label, "exit_code"))))
    lines.append(_row("load before", per_run(lambda label: record_value(label, "load_before"))))
    lines.append(_row("load after", per_run(lambda label: record_value(label, "load_after"))))
    lines.append(
        _row("MemAvailable before kB", per_run(lambda label: record_value(label, "mem_before_kb")))
    )
    lines.append(
        _row("MemAvailable after kB", per_run(lambda label: record_value(label, "mem_after_kb")))
    )
    lines.append(_row(f"{FIREFOX_JOB} wall s", [_value(run.wall) for run in timings]))
    lines.append(_row(f"{FIREFOX_JOB} cases", [_value(run.cases) for run in timings]))
    for step in _step_order(timings):
        lines.append(
            _row(f"step {step} s (n)", [_step_value(run.steps.get(step)) for run in timings])
        )
    return lines


def write_summary(out_dir: Path, records: Sequence[RunRecord]) -> None:
    (out_dir / SUMMARY_NAME).write_text(
        json.dumps({"runs": [asdict(record) for record in records]}, indent=2) + "\n",
        encoding="utf-8",
    )


def read_summary(out_dir: Path) -> list[RunRecord]:
    """The records an earlier run wrote.

    Raises OSError when the summary file cannot be read, and ValueError, KeyError or TypeError when it is
    truncated or not a summary of this script.
    """
    data = json.loads((out_dir / SUMMARY_NAME).read_text(encoding="utf-8"))
    return [RunRecord(**run) for run in data["runs"]]


def used_timing_dirs(out_dir: Path) -> list[Path]:
    """The timing dirs an earlier run left under out_dir; a new run would append to their files."""
    candidates = (out_dir / label / TIMING_SUBDIR for label, _ in RUNS)
    return [path for path in candidates if path.exists()]


def main(
    argv: Sequence[str],
    runner: Runner = run_nothing,
    read_proc: ProcReader = read_nothing,
) -> int:
    """Measure both runs, or only reprint with --report-only, then print the table.

    Returns 2, with one stderr line, when there is no readable summary to reprint or the output directory
    already holds timing data. Else 1 when any run exits non-zero (after printing the table), 0 otherwise.
    """
    parser = argparse.ArgumentParser(description="Compare browser_firefox alone with the full run.")
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--report-only", action="store_true", help="reprint the table, run nothing")
    args = parser.parse_args(list(argv))
    # Absolute: check-all.sh runs from the repo root, so a relative path would name another directory there.
    out_dir: Path = args.output_dir.resolve()
    if args.report_only:
        try:
            records = read_summary(out_dir)
        except (OSError, ValueError, KeyError, TypeError) as error:
            reason = error.strerror if isinstance(error, OSError) else f"unreadable ({error!r})"
            print(f"no {SUMMARY_NAME} to report in {out_dir}: {reason}", file=sys.stderr)
            return 2
    else:
        used = used_timing_dirs(out_dir)
        if used:
            print(f"{used[0]} already exists; use a new output directory", file=sys.stderr)
            return 2
        out_dir.mkdir(parents=True, exist_ok=True)
        records = measure(out_dir, runner, read_proc)
        write_summary(out_dir, records)
    for line in format_table(out_dir, records):
        print(line)
    red = [record.label for record in records if record.exit_code != 0]
    if red:
        print(f"red run: {', '.join(red)}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], runner=run_check_all, read_proc=read_real_proc))
