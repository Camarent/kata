"""Scan page fixtures, part 2: pages b-07 (glossary of sewing) and b-08 (marine chronometer) through parser and hook.

Each test runs against its own scratch database from the e2e conftest. Nothing here calls a model.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from e2e.scan_pages_support import PageFixture, load_page, run_page
from support.scratch_db import ScratchDatabase

PAGE_IDS = ("b-07", "b-08")
SNAPSHOT_QUERIES = {
    "kg_sources": "SELECT id FROM kg_sources ORDER BY id",
    "kg_concepts": "SELECT id FROM kg_concepts ORDER BY id",
    "kg_points": "SELECT id FROM kg_points ORDER BY id",
    "kg_contexts": "SELECT id FROM kg_contexts ORDER BY id",
    "kg_mentions": "SELECT id FROM kg_mentions ORDER BY id",
}


@pytest.fixture(params=PAGE_IDS)
def page(request: pytest.FixtureRequest) -> PageFixture:
    return load_page(request.param)


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _column(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()) -> list[Any]:
    return [row[0] for row in conn.execute(sql, params).fetchall()]


def _snapshot(conn: psycopg.Connection[Any]) -> dict[str, list[Any]]:
    return {table: _column(conn, sql) for table, sql in SNAPSHOT_QUERIES.items()}


def _point_quotes(lines: str) -> list[str]:
    """Return the third field of each POINT line: the supporting quote, split on the pipe separator."""
    return [line.split(" | ")[2] for line in lines.splitlines() if line.startswith("POINT: ")]


def test_stored_counts_match_truth(db: ScratchDatabase, page: PageFixture) -> None:
    truth = page.truth
    with db.connect() as conn:
        user = _user(conn, "owner")
        run_page(conn, user, page)
        concepts = _column(conn, "SELECT name FROM kg_concepts ORDER BY id")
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


def test_every_point_quote_is_on_the_page(db: ScratchDatabase, page: PageFixture) -> None:
    quotes = _point_quotes(page.lines)
    assert quotes
    assert [quote for quote in quotes if quote not in page.page_text] == []
    with db.connect() as conn:
        user = _user(conn, "owner")
        output = run_page(conn, user, page)
    assert output["quote_missing"] == 0
    assert output["bad_lines"] == 0


def test_rescan_keeps_every_id(db: ScratchDatabase, page: PageFixture) -> None:
    with db.connect() as conn:
        user = _user(conn, "owner")
        run_page(conn, user, page)
        first = _snapshot(conn)
        run_page(conn, user, page)
        second = _snapshot(conn)
    assert first["kg_points"] and first["kg_concepts"]
    assert second == first
