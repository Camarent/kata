"""scripts/dev/latency_summary.py: medians, p95 and skipped-line count on a fixed sample."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path
from types import ModuleType

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "latency_summary.py"

SAMPLE = """\
2026-12-19 10:00:00 INFO kata_core.api.latency request method=GET route=/v1/a status=200 server_ms=40.0 wait_ms=3
2026-12-19 10:00:01 INFO kata_core.api.latency request method=GET route=/v1/a status=200 server_ms=10.0 wait_ms=0
boot complete, nothing to see
2026-12-19 10:00:02 INFO kata_core.api.latency request method=POST route=/v1/a status=201 server_ms=30.0 wait_ms=2
2026-12-19 10:00:03 INFO kata_core.api.latency request method=GET route=/v1/a status=200 server_ms=20.0 wait_ms=1
2026-12-19 10:00:04 INFO kata_core.api.latency request method=GET route=/v1/b status=404 server_ms=5.0 wait_ms=7
"""

EXPECTED = [
    "/v1/a requests=4 server_ms median=25.0 p95=40.0 wait_ms median=1.5 p95=3.0",
    "/v1/b requests=1 server_ms median=5.0 p95=5.0 wait_ms median=7.0 p95=7.0",
    "skipped 1 non-matching line(s)",
]


def load_script() -> ModuleType:
    spec = importlib.util.spec_from_file_location("latency_summary", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_summary_medians_and_p95_on_fixed_sample() -> None:
    module = load_script()
    assert module.summarise(SAMPLE.splitlines(keepends=True)) == EXPECTED


def test_p95_is_nearest_rank() -> None:
    module = load_script()
    assert module.p95([1.0, 2.0, 3.0, 4.0]) == 4.0
    assert module.p95([float(v) for v in range(1, 21)]) == 19.0


def test_no_matching_lines_reports_that() -> None:
    module = load_script()
    assert module.summarise(["nothing here\n"]) == [
        "no request lines found",
        "skipped 1 non-matching line(s)",
    ]


def test_stdin_input_prints_report() -> None:
    result = subprocess.run(
        [sys.executable, str(SCRIPT)],
        input=SAMPLE,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0
    assert result.stdout.splitlines() == EXPECTED


def test_file_argument_prints_report(tmp_path: Path) -> None:
    log = tmp_path / "latency.log"
    log.write_text(SAMPLE, encoding="utf-8")
    result = subprocess.run(
        [sys.executable, str(SCRIPT), str(log)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0
    assert result.stdout.splitlines() == EXPECTED


def test_missing_file_exits_2(tmp_path: Path) -> None:
    result = subprocess.run(
        [sys.executable, str(SCRIPT), str(tmp_path / "absent.log")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 2
    assert "cannot read" in result.stderr
