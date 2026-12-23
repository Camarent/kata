"""Scan graph output hook (T5): quote check, owner scope, rescan ids, malformed output stores nothing.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.graph.job_kinds import SCAN_GRAPH_KIND, SCAN_MATCH_KIND
from kata_core.graph.scan_output import scan_graph_output_hook
from kata_core.jobs.queue import Job, claim_next, enqueue, get_job
from kata_core.jobs.runner import load_registry
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
PAGE_KEY = "https://example.test/mitosis"
PAGE_URL = "https://example.test/mitosis"
PAGE_TEXT = "Mitosis divides the nucleus. Cells that divide by mitosis form two nuclei."
ENGINE = "fake-model"
PROMPT = "scan-graph-1"
TOPIC = ["Biology", "Cells"]
KG_TABLES = (
    "kg_sources",
    "kg_topics",
    "kg_concepts",
    "kg_points",
    "kg_contexts",
    "kg_mentions",
    "kg_edges",
)


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _job(conn: psycopg.Connection[Any], user_id: int, page_text: str = PAGE_TEXT) -> Job:
    payload = json.dumps(
        {"page_key": PAGE_KEY, "url": PAGE_URL, "title": "Mitosis", "text": page_text}
    )
    job_id = enqueue(conn, user_id, payload, kind=SCAN_GRAPH_KIND)
    job = claim_next(conn, user_id, T0, 60, kinds=(SCAN_GRAPH_KIND,))
    assert job is not None and job.id == job_id
    return job


def _run(conn: psycopg.Connection[Any], user_id: int, output: dict[str, Any]) -> dict[str, Any]:
    job = _job(conn, user_id)
    scan_graph_output_hook(conn, job, output)
    stored = get_job(conn, job.id, user_id)
    assert stored is not None and stored.output is not None
    return stored.output


def _output(rows: list[dict[str, Any]], bad_lines: int = 0) -> dict[str, Any]:
    return {"rows": rows, "bad_lines": bad_lines, "prompt_version": PROMPT, "engine": ENGINE}


def _concept(name: str = "Mitosis") -> dict[str, Any]:
    return {"kind": "concept", "name": name, "topic": TOPIC}


def _point(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "kind": "point",
        "concept": "Mitosis",
        "question": "What is mitosis?",
        "answer": "Cell division into two nuclei.",
        "quote": "Mitosis divides the nucleus.",
        "level": "core",
        "type": "recall",
        "claim_source": None,
        "scope": "private",
    }
    row.update(overrides)
    return row


def _ids(conn: psycopg.Connection[Any], table: str) -> list[int]:
    return [int(r[0]) for r in conn.execute(f"SELECT id FROM {table} ORDER BY id").fetchall()]


def _count(conn: psycopg.Connection[Any], table: str) -> int:
    row = conn.execute(f"SELECT count(*) FROM {table}").fetchone()
    assert row is not None
    return int(row[0])


def test_registry_maps_scan_graph_to_hook() -> None:
    assert load_registry().output_hooks[SCAN_GRAPH_KIND] is scan_graph_output_hook


def test_finished_scan_graph_job_queues_one_scan_match_job_per_concept(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "owner")
    _run(conn, user, _output([{"kind": "topic", "path": TOPIC}, _concept(), _concept("Nucleus")]))

    queued = conn.execute(
        "SELECT payload FROM jobs WHERE kind = %s ORDER BY id", (SCAN_MATCH_KIND,)
    ).fetchall()
    concept_ids = sorted(_ids(conn, "kg_concepts"))

    assert sorted(json.loads(str(r[0]))["concept_id"] for r in queued) == concept_ids
    assert len(concept_ids) == 2


def test_rescan_while_match_jobs_are_queued_adds_none(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "owner")
    output = _output([{"kind": "topic", "path": TOPIC}, _concept(), _concept("Nucleus")])
    _run(conn, user, output)

    _run(conn, user, output)

    queued = conn.execute("SELECT id FROM jobs WHERE kind = %s", (SCAN_MATCH_KIND,)).fetchall()
    assert len(queued) == 2


def test_rescan_after_match_jobs_are_done_adds_none(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "owner")
    output = _output([{"kind": "topic", "path": TOPIC}, _concept(), _concept("Nucleus")])
    _run(conn, user, output)
    conn.execute("UPDATE jobs SET status = 'done' WHERE kind = %s", (SCAN_MATCH_KIND,))

    _run(conn, user, output)

    queued = conn.execute("SELECT id FROM jobs WHERE kind = %s", (SCAN_MATCH_KIND,)).fetchall()
    assert len(queued) == 2


def test_rescan_of_same_output_keeps_every_id_and_adds_no_row(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "owner")
    rows = [
        {"kind": "topic", "path": TOPIC},
        _concept(),
        _concept("Nucleus"),
        _point(),
        {
            "kind": "context",
            "text": "Named in 1882.",
            "concept": "Mitosis",
            "topic": None,
            "scope": "private",
        },
        {"kind": "mentioned", "name": "Walther Flemming"},
        {"kind": "edge", "from": "Mitosis", "relation": "part of", "to": "Nucleus"},
    ]
    _run(conn, user, _output(rows))
    before = {
        table: _ids(conn, table)
        for table in ("kg_topics", "kg_concepts", "kg_points", "kg_contexts")
    }
    before_rows = {table: _count(conn, table) for table in KG_TABLES}

    _run(conn, user, _output(rows))

    assert len(before["kg_points"]) == 1
    assert {table: _ids(conn, table) for table in before} == before
    assert {table: _count(conn, table) for table in KG_TABLES} == before_rows


def test_point_with_absent_quote_is_dropped_and_concept_kept(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "owner")
    rows = [
        _concept(),
        _point(quote="Chromosomes condense in prophase."),
    ]

    stored = _run(conn, user, _output(rows))

    assert stored["quote_missing"] == 1
    assert stored["counts"]["points"] == 0
    assert _count(conn, "kg_points") == 0
    assert _count(conn, "kg_concepts") == 1


def test_quote_differing_only_in_case_and_spacing_is_kept(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "owner")
    rows = [
        _concept(),
        _point(question="Which part does mitosis divide?", quote="MITOSIS  divides\nthe NUCLEUS"),
    ]

    stored = _run(conn, user, _output(rows))

    assert stored["quote_missing"] == 0
    assert stored["counts"]["points"] == 1
    assert _count(conn, "kg_points") == 1


def test_public_point_has_no_owner_and_private_point_has_the_user(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "owner")
    rows = [
        _concept(),
        _point(question="Q public", scope="public"),
        _point(question="Q private", scope="private"),
        {
            "kind": "context",
            "text": "Ctx private",
            "concept": "Mitosis",
            "topic": None,
            "scope": "private",
        },
        {
            "kind": "context",
            "text": "Ctx public",
            "concept": "Mitosis",
            "topic": None,
            "scope": "public",
        },
    ]

    _run(conn, user, _output(rows))

    owners = dict(
        conn.execute("SELECT question, owner_user_id FROM kg_points ORDER BY question").fetchall()
    )
    assert owners == {"Q private": user, "Q public": None}
    context_owners = dict(
        conn.execute("SELECT text, owner_user_id FROM kg_contexts ORDER BY text").fetchall()
    )
    assert context_owners == {"Ctx private": user, "Ctx public": None}


@pytest.mark.parametrize(
    "rows",
    [
        pytest.param("topic", id="rows-not-a-list"),
        pytest.param([{"kind": "topic", "path": TOPIC}, {"kind": "bogus"}], id="unknown-kind"),
        pytest.param(
            [
                {"kind": "topic", "path": TOPIC},
                {"kind": "concept", "name": "X", "topic": None},
            ],
            id="concept-without-topic",
        ),
        pytest.param(
            [{"kind": "topic", "path": TOPIC}, _concept("...")],
            id="empty-concept-name-after-a-topic",
        ),
    ],
)
def test_malformed_output_raises_and_stores_nothing(
    conn: psycopg.Connection[Any], rows: Any
) -> None:
    user = _user(conn, "owner")
    job = _job(conn, user)
    output = {"rows": rows, "bad_lines": 0, "prompt_version": PROMPT, "engine": ENGINE}

    with pytest.raises(ValueError):
        scan_graph_output_hook(conn, job, output)

    assert {table: _count(conn, table) for table in KG_TABLES} == dict.fromkeys(KG_TABLES, 0)


def test_point_naming_concept_absent_from_scan_raises_and_stores_nothing(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "owner")
    job = _job(conn, user)
    output = _output([_point(concept="Mitosis")])

    with pytest.raises(ValueError, match="no concept row in this scan"):
        scan_graph_output_hook(conn, job, output)

    assert {table: _count(conn, table) for table in KG_TABLES} == dict.fromkeys(KG_TABLES, 0)


def test_edge_end_resolves_by_norm_name_and_missing_end_is_counted(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "owner")
    _run(conn, user, _output([_concept("Nucleus")]))

    stored = _run(
        conn,
        user,
        _output(
            [
                _concept(),
                {"kind": "edge", "from": "Mitosis", "relation": "part of", "to": "  nucleus "},
                {"kind": "edge", "from": "Mitosis", "relation": "requires", "to": "Spindle"},
            ]
        ),
    )

    assert stored["edge_missing"] == 1
    assert stored["counts"]["edges"] == 1
    assert _count(conn, "kg_edges") == 1


def test_scan_queues_at_most_max_match_jobs_per_scan(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("KATA_SCAN_MAX_MATCH_JOBS_PER_SCAN", "2")
    user = _user(conn, "owner")
    concepts = [_concept(), _concept("Nucleus"), _concept("Cell")]
    _run(conn, user, _output([{"kind": "topic", "path": TOPIC}, *concepts]))

    queued = conn.execute(
        "SELECT count(*) FROM jobs WHERE kind = %s", (SCAN_MATCH_KIND,)
    ).fetchone()
    assert queued is not None
    assert queued[0] == 2
    assert len(_ids(conn, "kg_concepts")) == 3
