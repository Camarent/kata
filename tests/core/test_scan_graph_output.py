"""The `scan.graph` output hook: it accepts the body the worker posts and rejects any other shape."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.graph.job_kinds import SCAN_GRAPH_KIND
from kata_core.graph.scan_graph_output import scan_graph_output_hook
from kata_core.jobs.queue import Job, claim_next, enqueue
from kata_core.jobs.runner import load_registry
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
VALID: dict[str, Any] = {
    "rows": [{"kind": "concept", "name": "Fraction", "topic": None}],
    "bad_lines": 1,
    "prompt_version": "scan-graph-2",
    "engine": "e2e-model",
}


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _graph_job(conn: psycopg.Connection[Any]) -> Job:
    row = conn.execute("INSERT INTO users (name) VALUES ('ana') RETURNING id").fetchone()
    assert row is not None
    user_id = int(row[0])
    job_id = enqueue(
        conn, user_id, '{"text": "A fraction names a part of a whole."}', kind=SCAN_GRAPH_KIND
    )
    job = claim_next(conn, user_id, T0, 60, kinds=(SCAN_GRAPH_KIND,))
    assert job is not None and job.id == job_id
    return job


def test_registry_maps_scan_graph_to_scan_graph_output_hook() -> None:
    assert load_registry().output_hooks[SCAN_GRAPH_KIND] is scan_graph_output_hook


def test_valid_graph_output_is_accepted(conn: psycopg.Connection[Any]) -> None:
    job = _graph_job(conn)
    scan_graph_output_hook(conn, job, dict(VALID))


@pytest.mark.parametrize(
    "change",
    [
        pytest.param(lambda body: body.pop("rows"), id="missing_rows"),
        pytest.param(lambda body: body.update(extra=1), id="extra_key"),
        pytest.param(lambda body: body.update(rows="rows"), id="rows_not_list"),
        pytest.param(lambda body: body.update(rows=["concept"]), id="row_not_object"),
        pytest.param(lambda body: body.update(rows=[{"name": "Fraction"}]), id="row_no_kind"),
        pytest.param(lambda body: body.update(bad_lines=True), id="bad_lines_bool"),
        pytest.param(lambda body: body.update(bad_lines=-1), id="bad_lines_below_zero"),
        pytest.param(lambda body: body.update(prompt_version=None), id="prompt_version_none"),
        pytest.param(lambda body: body.update(engine=""), id="engine_empty"),
    ],
)
def test_malformed_graph_output_is_rejected(conn: psycopg.Connection[Any], change: Any) -> None:
    job = _graph_job(conn)
    body = dict(VALID)
    change(body)
    with pytest.raises(ValueError):
        scan_graph_output_hook(conn, job, body)
