"""Optional timing records for the browser tests: one JSON line per timed step.

Recording is on only when the environment variable named by TIMING_DIR_ENV is set to a directory. Each xdist
worker appends to its own file there, timings-<worker>.jsonl, so workers never write the same file.
The case is the running pytest node id, read from PYTEST_CURRENT_TEST; outside a case it is "session".
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path

import pytest

TIMING_DIR_ENV = "KATA_BROWSER_TIMING_DIR"
_SESSION_CASE = "session"
_WORKER_ENV = "PYTEST_XDIST_WORKER"
_MAIN_WORKER = "main"
_FILE_PREFIX = "timings-"
_FILE_SUFFIX = ".jsonl"
_CURRENT_TEST_ENV = "PYTEST_CURRENT_TEST"


def current_case() -> str:
    """Return the running pytest node id without its phase suffix, or "session" outside a case."""
    raw = os.environ.get(_CURRENT_TEST_ENV, "")
    if not raw:
        return _SESSION_CASE
    return raw.rsplit(" ", 1)[0]


def write_record(case: str, step: str, seconds: float) -> None:
    """Append one record to this worker's file; the directory is created when missing.

    Raises OSError when the write fails: a lost timing record must not pass silently.
    """
    directory = Path(os.environ[TIMING_DIR_ENV])
    directory.mkdir(parents=True, exist_ok=True)
    worker = os.environ.get(_WORKER_ENV, _MAIN_WORKER)
    line = json.dumps({"case": case, "step": step, "seconds": seconds})
    with (directory / f"{_FILE_PREFIX}{worker}{_FILE_SUFFIX}").open("a", encoding="utf-8") as handle:
        handle.write(line + "\n")


def record_seconds(case: str, step: str, seconds: float) -> None:
    """Record a step timed elsewhere, such as a pytest report duration, for the given case node id."""
    if not os.environ.get(TIMING_DIR_ENV):
        return
    write_record(case, step, seconds)


@pytest.hookimpl(wrapper=True)
def record_phase_seconds(
    item: pytest.Item, call: pytest.CallInfo[None]
) -> Generator[None, pytest.TestReport, pytest.TestReport]:
    """A makereport hook that only records the phase duration; the report passes through unchanged.

    For a conftest that wants the timing records without the browser failure artifacts.
    """
    report = yield
    record_seconds(item.nodeid, report.when, report.duration)
    return report


@contextmanager
def timed(step: str) -> Generator[None]:
    """Time the block as one step of the running case; the record is written even when the block raises."""
    if not os.environ.get(TIMING_DIR_ENV):
        yield
        return
    case = current_case()
    start = time.perf_counter()
    try:
        yield
    finally:
        write_record(case, step, time.perf_counter() - start)
