"""The `scan.match` output hook: it accepts the body the worker posts and rejects any other shape."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.graph.job_kinds import SCAN_MATCH_KIND
from kata_core.graph.match_output import match_output_hook
from kata_core.jobs.queue import Job, claim_next, enqueue
from kata_core.jobs.runner import load_registry
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
VALID: dict[str, Any] = {
    "concept_id": 7,
    "candidates": [3, 5],
    "counts": {"name_hit": False, "applied": 1, "skipped": 0},
    "prompt_version": "scan-match-1",
}


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _match_job(conn: psycopg.Connection[Any]) -> Job:
    row = conn.execute("INSERT INTO users (name) VALUES ('ana') RETURNING id").fetchone()
    assert row is not None
    user_id = int(row[0])
    job_id = enqueue(conn, user_id, '{"concept_id": 7}', kind=SCAN_MATCH_KIND)
    job = claim_next(conn, user_id, T0, 60, kinds=(SCAN_MATCH_KIND,))
    assert job is not None and job.id == job_id
    return job


def test_registry_maps_scan_match_to_match_output_hook() -> None:
    assert load_registry().output_hooks[SCAN_MATCH_KIND] is match_output_hook


def test_valid_match_output_is_accepted(conn: psycopg.Connection[Any]) -> None:
    job = _match_job(conn)
    match_output_hook(conn, job, dict(VALID))


@pytest.mark.parametrize(
    "change",
    [
        pytest.param(lambda body: body.pop("counts"), id="missing_counts"),
        pytest.param(lambda body: body.update(extra=1), id="extra_key"),
        pytest.param(lambda body: body.update(concept_id=True), id="bool_concept_id"),
        pytest.param(lambda body: body.update(concept_id=0), id="concept_id_below_one"),
        pytest.param(lambda body: body.update(candidates="3,5"), id="candidates_not_list"),
        pytest.param(lambda body: body.update(candidates=["3"]), id="candidate_not_int"),
        pytest.param(lambda body: body.update(counts={"applied": "1"}), id="count_not_int"),
        pytest.param(lambda body: body.update(counts={"applied": True}), id="count_bool"),
        pytest.param(lambda body: body.update(counts={"name_hit": 1}), id="name_hit_not_bool"),
        pytest.param(lambda body: body.update(prompt_version=None), id="prompt_version_none"),
    ],
)
def test_malformed_match_output_is_rejected(conn: psycopg.Connection[Any], change: Any) -> None:
    job = _match_job(conn)
    body = dict(VALID)
    change(body)
    with pytest.raises(ValueError):
        match_output_hook(conn, job, body)


def test_every_worker_kind_that_posts_output_has_an_output_hook() -> None:
    import inspect

    from kata_worker.handlers import load_handlers

    hooks = load_registry().output_hooks
    posting = [
        kind
        for kind, handle in load_handlers().items()
        if "client.output(" in inspect.getsource(inspect.getmodule(handle) or handle)
    ]
    assert posting
    missing = sorted(kind for kind in posting if kind not in hooks)
    assert missing == []
