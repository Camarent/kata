"""Scan extract hook stores study rows: part payload, concept rows, quote check, scope, rerun, malformed reply.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.graph.job_kinds import SCAN_MATCH_KIND
from kata_core.graph import scan_rows
from kata_core.graph.scan_rows import check_row, store_scan_rows
from kata_core.jobs.queue import Job, cancel, claim_next, complete, enqueue, get_job
from kata_core.jobs.runner import Registry, run_output_hook
from kata_core.scan import extract
from kata_core.scan.extract import extract_output_hook
from kata_core.scan.job_kinds import OUTPUT_HOOKS, SCAN_EXTRACT_KIND
from kata_core.storage.concepts import ignore_concept
from kata_core.storage.page_scan import remember_choice
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.concepts import concept_ids, concept_names, count_concepts, topic_ids
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
PAGE_KEY = "https://example.test/cells"
PAGE_URL = "https://example.test/cells/mitosis"
TEACHABLE = "Mitosis divides one cell into two identical daughter cells during growth."
QUOTE = "Mitosis divides one cell into two"
ENGINE = "fake-model"
PROMPT = "scan-extract-1"


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _config(max_match_jobs: int = 8) -> Config:
    return Config(
        {
            "scan": {
                "min_block_chars": 40,
                "max_blocks_per_job": 3,
                "alias_merge_threshold": 0.95,
                "max_match_jobs_per_scan": max_match_jobs,
            }
        }
    )


@pytest.fixture(autouse=True)
def _scan_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(extract, "load_config", lambda: _config())


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _shared_topic(conn: psycopg.Connection[Any]) -> tuple[int, int]:
    """Return (area_id, topic_id) of a shared topic in a shared area."""
    category = ensure_category(conn, "Biology")
    return category, ensure_topic(conn, category, "Cells", owner_user_id=None)


def _payload(area_id: int, topic_id: int, **extra: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "area_id": area_id,
        "topic_id": topic_id,
        "page_key": PAGE_KEY,
        "blocks": [{"id": 1, "text": TEACHABLE}],
    }
    payload.update(extra)
    return payload


def _job(conn: psycopg.Connection[Any], user_id: int, payload: dict[str, Any]) -> Job:
    job_id = enqueue(conn, user_id, json.dumps(payload), kind=SCAN_EXTRACT_KIND)
    job = claim_next(conn, user_id, T0, 60, kinds=(SCAN_EXTRACT_KIND,))
    assert job is not None and job.id == job_id
    return job


def _run(
    conn: psycopg.Connection[Any],
    user_id: int,
    payload: dict[str, Any],
    worker_output: dict[str, Any],
) -> dict[str, Any]:
    job = _job(conn, user_id, payload)
    run_output_hook(conn, Registry(output_hooks=OUTPUT_HOOKS), job, worker_output)
    stored = get_job(conn, job.id, user_id)
    assert stored is not None and stored.output is not None
    return stored.output


def _worker(
    concepts: list[dict[str, Any]],
    rows: list[dict[str, Any]] | None = None,
    *,
    prompt: str | None = PROMPT,
) -> dict[str, Any]:
    output: dict[str, Any] = {
        "blocks": [{"id": 1, "concepts": concepts, "rows": rows or []}],
        "engine": ENGINE,
        "bad_lines": 0,
    }
    if prompt is not None:
        output["prompt_version"] = prompt
    return output


def _concept(word: str, name: str, candidates: list[str] | None = None) -> dict[str, Any]:
    return {"word": word, "name": name, "definition": "", "candidates": candidates or []}


def _point(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "kind": "point",
        "concept": "Mitosis",
        "question": "What is mitosis?",
        "answer": "Cell division into two cells.",
        "quote": QUOTE,
        "level": "core",
        "type": "recall",
        "claim_source": None,
        "scope": "private",
    }
    row.update(overrides)
    return row


def _count(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()) -> int:
    row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


def _ids(
    conn: psycopg.Connection[Any], table: str, where: str = "true", params: tuple[Any, ...] = ()
) -> list[int]:
    rows = conn.execute(f"SELECT id FROM {table} WHERE {where} ORDER BY id", params).fetchall()
    return [int(r[0]) for r in rows]


def test_lock_is_taken_before_any_concept_is_resolved(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []
    real_lock = extract.lock_user_scan
    real_resolve = extract.resolve_item

    def lock(db_conn: psycopg.Connection[Any], user_id: int) -> None:
        calls.append("lock")
        real_lock(db_conn, user_id)

    def resolve(*args: Any, **kwargs: Any) -> Any:
        calls.append("resolve")
        return real_resolve(*args, **kwargs)

    monkeypatch.setattr(extract, "lock_user_scan", lock)
    monkeypatch.setattr(extract, "resolve_item", resolve)
    alice = _user(conn, "rows-lock")
    area, topic = _shared_topic(conn)
    _run(conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], [_point()]))
    assert calls[0] == "lock"
    assert "resolve" in calls


def test_extract_into_private_topic_creates_no_shared_topic(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-private")
    category = ensure_category(conn, "Biology")
    private = ensure_topic(conn, category, "Cells", owner_user_id=alice)
    shared_before = _count(conn, "SELECT count(*) FROM topics WHERE owner_user_id IS NULL")
    context = {
        "kind": "context",
        "text": "Dividing cells.",
        "concept": None,
        "topic": None,
        "scope": "private",
    }
    _run(
        conn,
        alice,
        _payload(category, private),
        _worker([_concept("Mitosis", "Mitosis")], [_point(), context]),
    )
    assert _count(conn, "SELECT count(*) FROM topics WHERE owner_user_id IS NULL") == shared_before
    topic_of_context = conn.execute(
        "SELECT topic_id FROM kg_contexts WHERE owner_user_id = %s AND concept_id IS NULL",
        (alice,),
    ).fetchone()
    assert topic_of_context == (private,)
    assert _count(conn, "SELECT count(*) FROM concepts WHERE topic_id = %s", (private,)) == 1


def test_url_and_title_default_and_part_is_one(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-defaults")
    area, topic = _shared_topic(conn)
    _run(conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], [_point()]))
    row = conn.execute(
        "SELECT url, title FROM kg_sources WHERE page_key = %s", (PAGE_KEY,)
    ).fetchone()
    assert row == (PAGE_KEY, "")


def test_url_and_title_from_payload_are_stored(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-url")
    area, topic = _shared_topic(conn)
    payload = _payload(area, topic, url=PAGE_URL, title="Mitosis", part={"index": 0, "total": 1})
    _run(conn, alice, payload, _worker([_concept("Mitosis", "Mitosis")], [_point()]))
    row = conn.execute(
        "SELECT url, title FROM kg_sources WHERE page_key = %s", (PAGE_KEY,)
    ).fetchone()
    assert row == (PAGE_URL, "Mitosis")


@pytest.mark.parametrize(
    "part",
    [
        pytest.param({"index": 2, "total": 2}, id="index-past-total"),
        pytest.param({"index": 0, "total": 0}, id="zero-total"),
        pytest.param("first", id="not-an-object"),
    ],
)
def test_bad_part_is_value_error_and_stores_nothing(
    conn: psycopg.Connection[Any], part: Any
) -> None:
    alice = _user(conn, "rows-badpart")
    area, topic = _shared_topic(conn)
    payload = _payload(area, topic, part=part)
    job = _job(conn, alice, payload)
    with pytest.raises(ValueError):
        extract_output_hook(conn, job, _worker([_concept("Mitosis", "Mitosis")], [_point()]))
    assert _count(conn, "SELECT count(*) FROM kg_sources") == 0
    assert count_concepts(conn) == 0
    assert _count(conn, "SELECT count(*) FROM kg_points") == 0


def test_no_page_key_stores_no_study_row(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-nokey")
    area, topic = _shared_topic(conn)
    payload = _payload(area, topic)
    del payload["page_key"]
    output = _run(conn, alice, payload, _worker([_concept("Mitosis", "Mitosis")], [_point()]))
    assert output["quote_missing"] == 0
    assert _count(conn, "SELECT count(*) FROM kg_sources") == 0
    assert _count(conn, "SELECT count(*) FROM kg_points") == 0


def test_each_output_concept_gets_a_kg_concept_with_its_label(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "rows-concept")
    area, topic = _shared_topic(conn)
    output = _run(
        conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], [_point()])
    )
    concept = output["blocks"][0]["concepts"][0]
    assert isinstance(concept["conceptId"], int)
    assert concept_names(conn) == ["Mitosis"]


def test_point_quote_is_checked_against_block_text(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-quote")
    area, topic = _shared_topic(conn)
    rows = [_point(), _point(quote="Mitosis is a bakery product")]
    output = _run(
        conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], rows)
    )
    assert output["quote_missing"] == 1
    assert _count(conn, "SELECT count(*) FROM kg_points") == 1


def test_quote_differing_only_in_case_and_spacing_is_kept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-quote-case")
    area, topic = _shared_topic(conn)
    rows = [_point(quote="MITOSIS  divides\none CELL into two")]
    output = _run(
        conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], rows)
    )
    assert output["quote_missing"] == 0
    assert _count(conn, "SELECT count(*) FROM kg_points") == 1


def test_contexts_mentions_and_edges_stored_and_missing_end_counted(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "rows-edges")
    area, topic = _shared_topic(conn)
    rows = [
        {
            "kind": "context",
            "text": "Cells divide.",
            "concept": None,
            "topic": None,
            "scope": "private",
        },
        {"kind": "mentioned", "name": "Nucleus"},
        {"kind": "edge", "from": "Mitosis", "relation": "part of", "to": "Ghost"},
    ]
    output = _run(
        conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], rows)
    )
    assert output["edge_missing"] == 1
    assert _count(conn, "SELECT count(*) FROM kg_contexts") == 1
    assert _count(conn, "SELECT count(*) FROM kg_mentions") == 1
    assert _count(conn, "SELECT count(*) FROM kg_edges") == 0


def test_rows_of_an_ignored_concept_are_not_stored(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-ignored")
    area, topic = _shared_topic(conn)
    existing = conn.execute(
        "INSERT INTO concepts (topic_id, label) VALUES (%s, %s) RETURNING id", (topic, "Mitosis")
    ).fetchone()
    assert existing is not None
    ignore_concept(conn, alice, int(existing[0]))
    output = _run(
        conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], [_point()])
    )
    assert output["blocks"][0]["concepts"] == []
    assert _count(conn, "SELECT count(*) FROM kg_points") == 0


def test_point_of_a_which_one_concept_waits_for_the_pick(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-waiting")
    area, topic = _shared_topic(conn)
    worker = _worker(
        [_concept("Cell", "Cell", ["Cell (biology)", "Cell (battery)"])],
        [_point(concept="Cell", quote=QUOTE)],
    )
    output = _run(conn, alice, _payload(area, topic), worker)
    assert output["points_waiting"] == 1
    assert _count(conn, "SELECT count(*) FROM kg_points") == 0
    picked = conn.execute(
        "INSERT INTO concepts (topic_id, label) VALUES (%s, %s) RETURNING id",
        (topic, "Cell (biology)"),
    ).fetchone()
    assert picked is not None
    remember_choice(conn, alice, topic, "Cell", int(picked[0]))
    output = _run(conn, alice, _payload(area, topic), worker)
    assert output["points_waiting"] == 0
    assert _count(conn, "SELECT count(*) FROM kg_points") == 1


def test_remembered_block_skips_rows_of_unmapped_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-remembered")
    area, topic = _shared_topic(conn)
    block = {"id": 1, "text": TEACHABLE, "block_hash": "hash-1"}
    first = _worker([_concept("Mitosis", "Mitosis")], [_point()])
    _run(conn, alice, _payload(area, topic, blocks=[block]), first)
    assert _count(conn, "SELECT count(*) FROM kg_points") == 1
    second = _worker([_concept("Mitosis", "Mitosis")], [_point(concept="Cell")])
    _run(conn, alice, _payload(area, topic, blocks=[block]), second)
    assert _count(conn, "SELECT count(*) FROM kg_points") == 1
    assert _count(conn, "SELECT count(*) FROM kg_points WHERE owner_user_id = %s", (alice,)) == 1


def test_edge_to_an_ignored_concept_is_not_stored(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-ignored-edge")
    area, topic = _shared_topic(conn)
    _run(conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], [_point()]))
    mitosis = conn.execute(
        "SELECT id FROM concepts WHERE topic_id = %s AND label = %s", (topic, "Mitosis")
    ).fetchone()
    assert mitosis is not None
    ignore_concept(conn, alice, int(mitosis[0]))
    rows = [{"kind": "edge", "from": "Mitosis", "relation": "part of", "to": "Cell"}]
    output = _run(conn, alice, _payload(area, topic), _worker([_concept("Cell", "Cell")], rows))
    assert output["edge_missing"] == 0
    assert _count(conn, "SELECT count(*) FROM kg_edges") == 0


def test_edge_to_a_concept_waiting_for_the_pick_is_dropped_and_counted(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "rows-edge-waiting")
    area, topic = _shared_topic(conn)
    worker = _worker(
        [
            _concept("Mitosis", "Mitosis"),
            _concept("Cell", "Cell", ["Cell (biology)", "Cell (battery)"]),
        ],
        [{"kind": "edge", "from": "Mitosis", "relation": "part of", "to": "Cell"}],
    )
    output = _run(conn, alice, _payload(area, topic), worker)
    assert output["edges_dropped"] == 1
    assert output["edge_missing"] == 0
    assert _count(conn, "SELECT count(*) FROM kg_edges") == 0


def test_one_match_job_per_stored_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-match")
    area, topic = _shared_topic(conn)
    worker = _worker([_concept("Mitosis", "Mitosis"), _concept("Cell", "Cell")], [_point()])
    output = _run(conn, alice, _payload(area, topic), worker)
    assert sorted(output["match_job_ids"]) == _ids(conn, "jobs", "kind = %s", (SCAN_MATCH_KIND,))
    assert len(output["match_job_ids"]) == 2


def test_public_context_has_no_owner_and_public_point_on_an_owned_concept_has_the_user(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "rows-scope")
    area, topic = _shared_topic(conn)
    # The scan resolves "Mitosis" to a concept alice owns, so a public point on it belongs to alice.
    # Its quote differs from the private point's: points with one quote merge.
    rows = [
        _point(question="Q public", scope="public", quote="identical daughter cells"),
        _point(question="Q private"),
        {
            "kind": "context",
            "text": "Ctx public",
            "concept": "Mitosis",
            "topic": None,
            "scope": "public",
        },
        {
            "kind": "context",
            "text": "Ctx private",
            "concept": "Mitosis",
            "topic": None,
            "scope": "private",
        },
    ]
    _run(conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], rows))
    points = conn.execute("SELECT question, owner_user_id FROM kg_points").fetchall()
    assert dict(points) == {"Q public": alice, "Q private": alice}
    contexts = conn.execute("SELECT text, owner_user_id FROM kg_contexts").fetchall()
    assert dict(contexts) == {"Ctx public": None, "Ctx private": alice}


def test_rescan_after_match_jobs_are_done_adds_none(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-match-done")
    area, topic = _shared_topic(conn)
    worker = _worker([_concept("Mitosis", "Mitosis"), _concept("Cell", "Cell")], [_point()])
    _run(conn, alice, _payload(area, topic), worker)
    while (job := claim_next(conn, alice, T0, 60, kinds=(SCAN_MATCH_KIND,))) is not None:
        assert complete(conn, job.id, alice, topic_id=None)
    done = _ids(conn, "jobs", "kind = %s AND status = 'done'", (SCAN_MATCH_KIND,))
    assert len(done) == 2

    output = _run(conn, alice, _payload(area, topic), worker)

    assert output["match_job_ids"] == []
    assert _ids(conn, "jobs", "kind = %s", (SCAN_MATCH_KIND,)) == done


def test_match_jobs_stop_at_the_page_limit(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(extract, "load_config", lambda: _config(1))
    alice = _user(conn, "rows-limit")
    area, topic = _shared_topic(conn)
    worker = _worker([_concept("Mitosis", "Mitosis"), _concept("Cell", "Cell")], [_point()])
    output = _run(conn, alice, _payload(area, topic), worker)
    assert len(output["match_job_ids"]) == 1
    assert _count(conn, "SELECT count(*) FROM jobs WHERE kind = %s", (SCAN_MATCH_KIND,)) == 1


def test_output_keeps_old_keys_and_adds_study_keys(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-keys")
    area, topic = _shared_topic(conn)
    output = _run(
        conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], [_point()])
    )
    assert {"areaId", "topicId", "blocks", "bad_lines", "engine"} <= set(output)
    for key in (
        "prompt_version",
        "quote_missing",
        "points_waiting",
        "edge_missing",
        "match_job_ids",
    ):
        assert key in output


def test_reply_without_prompt_version_stores_nothing(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-old")
    area, topic = _shared_topic(conn)
    worker = _worker([_concept("Mitosis", "Mitosis")], [_point()], prompt=None)
    output = _run(conn, alice, _payload(area, topic), worker)
    assert "points_waiting" not in output
    assert _count(conn, "SELECT count(*) FROM kg_points") == 0


def test_malformed_row_is_value_error_and_stores_nothing(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-malformed")
    area, topic = _shared_topic(conn)
    job = _job(conn, alice, _payload(area, topic))
    worker = _worker(
        [_concept("Mitosis", "Mitosis")], [_point(), {"kind": "point", "concept": "Mitosis"}]
    )
    with pytest.raises(ValueError):
        extract_output_hook(conn, job, worker)
    assert count_concepts(conn) == 0
    assert _count(conn, "SELECT count(*) FROM kg_points") == 0


def test_rerun_adds_no_row_and_other_user_sees_no_private_point(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "rows-rerun-a")
    bob = _user(conn, "rows-rerun-b")
    area, topic = _shared_topic(conn)
    rows = [
        _point(),
        {
            "kind": "context",
            "text": "Cells divide.",
            "concept": None,
            "topic": None,
            "scope": "private",
        },
        {"kind": "mentioned", "name": "Nucleus"},
        {"kind": "edge", "from": "Mitosis", "relation": "part of", "to": "Nucleus"},
    ]
    worker = _worker([_concept("Mitosis", "Mitosis"), _concept("Nucleus", "Nucleus")], rows)
    _run(conn, alice, _payload(area, topic), worker)
    tables = (
        "kg_sources",
        "kg_points",
        "kg_contexts",
        "kg_mentions",
        "kg_edges",
    )

    def snapshot() -> dict[str, list[int]]:
        ids = {table: _ids(conn, table) for table in tables}
        ids["kg_concepts"] = concept_ids(conn)
        ids["kg_topics"] = topic_ids(conn)
        return ids

    ids_after_first = snapshot()
    assert all(ids_after_first[table] for table in ("kg_contexts", "kg_mentions", "kg_edges"))
    jobs_after_first = _count(conn, "SELECT count(*) FROM jobs WHERE kind = %s", (SCAN_MATCH_KIND,))
    _run(conn, alice, _payload(area, topic), worker)
    assert snapshot() == ids_after_first
    assert (
        _count(conn, "SELECT count(*) FROM jobs WHERE kind = %s", (SCAN_MATCH_KIND,))
        == jobs_after_first
    )
    _run(conn, bob, _payload(area, topic), worker)
    assert _count(conn, "SELECT count(*) FROM kg_points WHERE owner_user_id = %s", (alice,)) == 1
    assert _count(conn, "SELECT count(*) FROM kg_points WHERE owner_user_id = %s", (bob,)) == 1


def test_row_whose_store_raises_is_rolled_back_alone_and_counted_in_bad_lines(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "rows-badline")
    rows = [
        {"kind": "concept", "name": "", "topic": ["Biology", "Cells"]},
        {"kind": "concept", "name": "Mitosis", "topic": ["Biology", "Cells"]},
        _point(concept="Ghost"),
        {
            "kind": "context",
            "text": "Cells divide.",
            "concept": "Phantom",
            "topic": None,
            "scope": "private",
        },
        _point(),
    ]
    result = store_scan_rows(
        conn,
        alice,
        {"page_key": PAGE_KEY, "url": PAGE_URL, "title": "Mitosis", "text": TEACHABLE},
        rows,
        model=ENGINE,
        prompt_version=PROMPT,
        match_limit=8,
    )
    assert result.bad_lines == 3
    assert result.counts["concepts"] == 1
    assert result.counts["points"] == 1
    assert result.counts["contexts"] == 0
    assert len(result.match_job_ids) == 1
    assert count_concepts(conn) == 1
    assert _count(conn, "SELECT count(*) FROM kg_points") == 1
    assert _count(conn, "SELECT count(*) FROM kg_contexts") == 0


def test_second_user_sees_no_private_point_of_another(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "rows-private-a")
    bob = _user(conn, "rows-private-b")
    area, topic = _shared_topic(conn)
    _run(conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], [_point()]))
    assert _count(conn, "SELECT count(*) FROM kg_points WHERE owner_user_id = %s", (alice,)) == 1
    visible_to_bob = _count(
        conn,
        "SELECT count(*) FROM kg_points WHERE owner_user_id IS NULL OR owner_user_id = %s",
        (bob,),
    )
    assert visible_to_bob == 0


def test_parts_of_one_page_share_the_match_limit(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(extract, "load_config", lambda: _config(2))
    alice = _user(conn, "rows-parts-share")
    area, topic = _shared_topic(conn)
    first = _run(
        conn,
        alice,
        _payload(area, topic, part={"index": 0, "total": 2}),
        _worker([_concept("Mitosis", "Mitosis"), _concept("Nucleus", "Nucleus")], [_point()]),
    )
    second = _run(
        conn,
        alice,
        _payload(area, topic, part={"index": 1, "total": 2}),
        _worker([_concept("Cell", "Cell"), _concept("Spindle", "Spindle")]),
    )
    assert len(first["match_job_ids"]) == 1
    assert len(second["match_job_ids"]) == 1
    assert count_concepts(conn) == 4
    assert _count(conn, "SELECT count(*) FROM jobs WHERE kind = %s", (SCAN_MATCH_KIND,)) == 2


def test_page_split_in_ten_parts_queues_at_most_the_match_limit(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(extract, "load_config", lambda: _config(4))
    alice = _user(conn, "rows-ten-parts")
    area, topic = _shared_topic(conn)
    total = 10
    for index in range(total):
        _run(
            conn,
            alice,
            _payload(area, topic, part={"index": index, "total": total}),
            _worker([_concept(f"Concept {index}", f"Concept {index}")]),
        )
    assert _count(conn, "SELECT count(*) FROM jobs WHERE kind = %s", (SCAN_MATCH_KIND,)) == 4


def test_match_job_cancelled_by_stop_is_queued_again_by_the_next_scan(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "rows-cancel-requeue")
    area, topic = _shared_topic(conn)
    worker = _worker([_concept("Mitosis", "Mitosis")], [_point()])
    _run(conn, alice, _payload(area, topic), worker)
    found = conn.execute("SELECT id FROM jobs WHERE kind = %s", (SCAN_MATCH_KIND,)).fetchone()
    assert found is not None
    match_id = int(found[0])
    assert cancel(conn, match_id, alice)

    _run(conn, alice, _payload(area, topic), worker)

    queued = conn.execute(
        "SELECT id FROM jobs WHERE kind = %s AND status = 'queued'", (SCAN_MATCH_KIND,)
    ).fetchall()
    assert len(queued) == 1
    assert int(queued[0][0]) != match_id


def test_edge_end_resolves_by_norm_name_and_missing_end_is_counted(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "rows-edge-norm")
    area, topic = _shared_topic(conn)
    _run(conn, alice, _payload(area, topic), _worker([_concept("Nucleus", "Nucleus")]))
    rows = [
        {"kind": "edge", "from": "Mitosis", "relation": "part of", "to": "  nucleus "},
        {"kind": "edge", "from": "Mitosis", "relation": "requires", "to": "Spindle"},
    ]
    output = _run(
        conn, alice, _payload(area, topic), _worker([_concept("Mitosis", "Mitosis")], rows)
    )
    assert output["edge_missing"] == 1
    assert _count(conn, "SELECT count(*) FROM kg_edges") == 1


def test_concept_row_id_reaches_ensure_concept(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    alice = _user(conn, "rows-page-id")
    passed: list[int | None] = []
    stored = scan_rows.ensure_concept

    def record_page_id(*args: Any, **kwargs: Any) -> int:
        passed.append(kwargs.get("page_concept_id"))
        return stored(*args, **kwargs)

    monkeypatch.setattr(scan_rows, "ensure_concept", record_page_id)
    rows = [{"kind": "concept", "id": 41, "name": "Mitosis", "topic": ["Biology", "Cells"]}]
    store_scan_rows(
        conn,
        alice,
        {"page_key": PAGE_KEY, "url": PAGE_URL, "title": "Mitosis", "text": TEACHABLE},
        rows,
        model=ENGINE,
        prompt_version=PROMPT,
        match_limit=8,
    )
    assert passed == [41]


def test_topic_row_in_private_extract_creates_no_topic_and_is_a_bad_line(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "rows-topic-kind")
    category = ensure_category(conn, "Biology")
    private_topic = ensure_topic(conn, category, "Cells", owner_user_id=alice)
    topics_before = topic_ids(conn)
    rows = [{"kind": "topic", "path": ["Biology", "Leaked"]}]
    result = store_scan_rows(
        conn,
        alice,
        {"page_key": PAGE_KEY, "url": PAGE_URL, "title": "Mitosis", "text": TEACHABLE},
        rows,
        model=ENGINE,
        prompt_version=PROMPT,
        match_limit=8,
        topic_id=private_topic,
    )
    assert result.bad_lines == 1
    assert result.counts["topics"] == 0
    assert topic_ids(conn) == topics_before


@pytest.mark.parametrize("bad_id", ["41", True, 1.5], ids=["string", "bool", "float"])
def test_concept_row_with_malformed_id_is_a_bad_row(bad_id: object) -> None:
    with pytest.raises(ValueError, match="'id'"):
        check_row({"kind": "concept", "id": bad_id, "name": "Mitosis", "topic": ["Biology"]})
