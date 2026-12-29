"""Scan page fixtures, part 1: page a-07 (short Wikipedia page, one concept) through parser and hook.

Each test runs against its own scratch database from the e2e conftest. The live-model test is opt-in
(`-m live_model`); the default run deselects it and never calls a model.
"""

from __future__ import annotations

import json
from typing import Any

import psycopg
import pytest
from kata_worker.handlers.scan_extract import _payloads
from e2e.scan_pages_support import PageFixture, load_page, run_page
from support.scratch_db import ScratchDatabase

PAGE_ID = "a-07"
# Relay cap for the live prompt: well above the a-07 page, so the page goes in one part.
LIVE_PROMPT_CAP_BYTES = 64 * 1024
SNAPSHOT_QUERIES = {
    "kg_sources": "SELECT id FROM kg_sources ORDER BY id",
    "concepts": "SELECT id FROM concepts ORDER BY id",
    "kg_points": "SELECT id FROM kg_points ORDER BY id",
    "kg_contexts": "SELECT id FROM kg_contexts ORDER BY id",
    "kg_mentions": "SELECT id FROM kg_mentions ORDER BY id",
}


@pytest.fixture
def page() -> PageFixture:
    return load_page(PAGE_ID)


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _column(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()) -> list[Any]:
    return [row[0] for row in conn.execute(sql, params).fetchall()]


def _snapshot(conn: psycopg.Connection[Any]) -> dict[str, list[Any]]:
    return {table: _column(conn, sql) for table, sql in SNAPSHOT_QUERIES.items()}


def test_a07_stored_counts_match_truth(db: ScratchDatabase, page: PageFixture) -> None:
    truth = page.truth
    with db.connect() as conn:
        user = _user(conn, "owner")
        run_page(conn, user, page)
        concepts = _column(conn, "SELECT label FROM concepts ORDER BY id")
        point_count = len(_column(conn, "SELECT id FROM kg_points"))
        claims = _column(conn, "SELECT claim_source FROM kg_points WHERE claim_source IS NOT NULL")
        mentions = _column(conn, "SELECT name FROM kg_mentions ORDER BY id")
        contexts = _column(conn, "SELECT text FROM kg_contexts ORDER BY id")
        history_points = _column(
            conn,
            "SELECT id FROM kg_points WHERE question = ANY(%s) OR answer = ANY(%s)",
            (contexts, contexts),
        )

    assert concepts == truth["concepts"]
    assert truth["points"]["min"] <= point_count <= truth["points"]["max"]
    assert claims == [truth["claims"]["claim_source"]] * truth["claims"]["count"]
    assert sorted(mentions) == sorted(truth["mentions"])
    assert not set(mentions) & set(concepts)
    assert contexts == truth["history_contexts"]
    assert history_points == []


def test_a07_every_point_quote_is_on_the_page(db: ScratchDatabase, page: PageFixture) -> None:
    with db.connect() as conn:
        user = _user(conn, "owner")
        output = run_page(conn, user, page)
    assert output["quote_missing"] == 0
    assert output["bad_lines"] == 0


def test_a07_rescan_keeps_every_id(db: ScratchDatabase, page: PageFixture) -> None:
    with db.connect() as conn:
        user = _user(conn, "owner")
        run_page(conn, user, page)
        first = _snapshot(conn)
        run_page(conn, user, page)
        second = _snapshot(conn)
    assert first["kg_points"] and first["concepts"]
    assert second == first


@pytest.mark.live_model
def test_a07_live_model_prompt_carries_whole_page(page: PageFixture) -> None:
    """Build the scan_extract request for a-07 at the live relay cap. No model is called here."""
    payload = json.dumps(
        {"area_id": 1, "topic_id": 1, "blocks": [{"id": 1, "text": page.page_text}]}
    )
    requests = _payloads(payload, cap=LIVE_PROMPT_CAP_BYTES)
    assert [json.loads(request)["blocks"][0]["text"] for request in requests] == [page.page_text]
