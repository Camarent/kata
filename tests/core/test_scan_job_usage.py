"""Scan jobs report the tokens they used: the worker's CallLog sums them, the output hooks keep a well-formed usage."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.jobs.queue import Job, claim_next, enqueue, get_job
from kata_core.jobs.runner import Registry, run_output_hook
from kata_core.scan import classify, extract
from kata_core.scan.job_kinds import OUTPUT_HOOKS, SCAN_CLASSIFY_KIND, SCAN_EXTRACT_KIND
from kata_worker.providers.base import TokenUsage
from kata_worker.providers.router import Routed
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_worker.scan_call_log import CallLog
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
PAGE_KEY = "https://example.test/usage-page"
TEACHABLE = "Mitosis divides one cell into two identical daughter cells during growth."


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


@pytest.fixture(autouse=True)
def _scan_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(classify, "load_config", lambda: Config({"scan": {"max_candidates": 5}}))
    monkeypatch.setattr(
        extract,
        "load_config",
        lambda: Config(
            {
                "scan": {
                    "min_block_chars": 40,
                    "max_blocks_per_job": 3,
                    "alias_merge_threshold": 0.95,
                }
            }
        ),
    )


class _ScriptedRouter:
    """A fake router: each call answers with the next usage in `usages`, no network."""

    def __init__(self, usages: list[TokenUsage | None]) -> None:
        self._usages = list(usages)

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        return Routed(reply="ok", engine="cloud", usage=self._usages.pop(0))


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _leased(conn: psycopg.Connection[Any], user_id: int, kind: str, payload: str) -> Job:
    job_id = enqueue(conn, user_id, payload, kind=kind)
    job = claim_next(conn, user_id, T0, 60, kinds=(kind,))
    assert job is not None and job.id == job_id
    return job


def _stored_output(conn: psycopg.Connection[Any], job: Job, user_id: int) -> dict[str, Any]:
    stored = get_job(conn, job.id, user_id)
    assert stored is not None and stored.output is not None
    return stored.output


def _run_classify(
    conn: psycopg.Connection[Any], user_id: int, worker_output: dict[str, Any]
) -> dict[str, Any]:
    payload = json.dumps({"page_key": PAGE_KEY, "text": "Cells divide by mitosis."})
    job = _leased(conn, user_id, SCAN_CLASSIFY_KIND, payload)
    run_output_hook(conn, Registry(output_hooks=OUTPUT_HOOKS), job, worker_output)
    return _stored_output(conn, job, user_id)


def _run_extract(
    conn: psycopg.Connection[Any], user_id: int, worker_output: dict[str, Any]
) -> dict[str, Any]:
    area_id = ensure_category(conn, "Biology")
    topic_id = ensure_topic(conn, area_id, "Cells", owner_user_id=None)
    payload = json.dumps(
        {"area_id": area_id, "topic_id": topic_id, "blocks": [{"id": 1, "text": TEACHABLE}]}
    )
    job = _leased(conn, user_id, SCAN_EXTRACT_KIND, payload)
    run_output_hook(conn, Registry(output_hooks=OUTPUT_HOOKS), job, worker_output)
    return _stored_output(conn, job, user_id)


def _classify_output(usage: Any) -> dict[str, Any]:
    output: dict[str, Any] = {"area": "Biology", "topic": "Cells", "candidates": []}
    if usage is not None:
        output["usage"] = usage
    return output


def test_extract_output_sums_a_retried_call() -> None:
    counted = CallLog(
        _ScriptedRouter(
            [
                TokenUsage(input_tokens=10, output_tokens=3, model="model-a"),
                TokenUsage(input_tokens=5, output_tokens=2, model="model-a"),
            ]
        )
    )
    counted.route("scan_extract", "system", "first try")
    counted.route("scan_extract", "system", "retry")
    rows = counted.usage_rows()
    assert rows == [{"model": "model-a", "calls": 2, "input_tokens": 15, "output_tokens": 5}]


def test_classify_output_keeps_usage(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    rows = [{"model": "model-a", "calls": 1, "input_tokens": 12, "output_tokens": 4}]
    stored = _run_classify(conn, alice, _classify_output(rows))
    assert stored["usage"] == rows


@pytest.mark.parametrize(
    "usage",
    [
        "not a list",
        [{"calls": 1, "input_tokens": 1, "output_tokens": 1}],
        [{"model": "m", "calls": -1, "input_tokens": 1, "output_tokens": 1}],
        [{"model": "m", "calls": True, "input_tokens": 1, "output_tokens": 1}],
        [{"model": "m", "calls": 1, "input_tokens": 1.5, "output_tokens": 1}],
    ],
    ids=["not_a_list", "no_model", "negative_calls", "bool_calls", "float_tokens"],
)
def test_malformed_usage_is_dropped(conn: psycopg.Connection[Any], usage: Any) -> None:
    alice = _user(conn, "alice")
    stored = _run_classify(conn, alice, _classify_output(usage))
    assert "usage" not in stored
    assert stored["area"] == "Biology"


def test_output_without_usage_is_accepted(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    stored = _run_classify(conn, alice, _classify_output(None))
    assert "usage" not in stored
    assert stored["topic"] == "Cells"
    extracted = _run_extract(conn, alice, {"blocks": [], "bad_lines": 0})
    assert "usage" not in extracted
