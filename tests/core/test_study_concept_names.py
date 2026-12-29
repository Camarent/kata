"""Concept name resolver (study): norm and alias matches, merged_into canonical ids, unmatched count.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
from kata_core.graph.identity import add_name, ensure_concept, ensure_topic_path
from kata_core.study.concept_names import resolve_concept_names
from support.scratch_db import ScratchDatabase

USER_ID = 1
KG_COUNT_TABLES = ("kg_topics", "kg_concepts", "kg_aliases", "kg_concept_topics", "kg_versions")


def _kg_counts(conn: psycopg.Connection[Any]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for table in KG_COUNT_TABLES:
        row = conn.execute(f"SELECT count(*) FROM {table}").fetchone()
        assert row is not None
        counts[table] = int(row[0])
    return counts


def test_exact_norm_match_resolves_to_concept_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        cell = ensure_concept(conn, "Cell", topic, "m1", "p1")
        result = resolve_concept_names(conn, USER_ID, ["  CELL, "])
    assert result.concept_ids == [cell]
    assert result.unmatched == 0


def test_alias_match_resolves_to_concept_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        cell = ensure_concept(conn, "Cell", topic, "m1", "p1")
        add_name(conn, cell, "Cyte", None, "match")
        result = resolve_concept_names(conn, USER_ID, ["cyte"])
    assert result.concept_ids == [cell]
    assert result.unmatched == 0


def test_merged_concept_resolves_to_canonical_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        canonical = ensure_concept(conn, "Cell", topic, "m1", "p1")
        loser = ensure_concept(conn, "Cytoplasm sac", topic, "m1", "p1")
        conn.execute("UPDATE kg_concepts SET merged_into = %s WHERE id = %s", (canonical, loser))
        result = resolve_concept_names(conn, USER_ID, ["Cytoplasm sac"])
    assert result.concept_ids == [canonical]
    assert result.unmatched == 0


def test_unknown_name_is_counted_and_not_created(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        cell = ensure_concept(conn, "Cell", topic, "m1", "p1")
        before = _kg_counts(conn)
        result = resolve_concept_names(conn, USER_ID, ["Cell", "Mitochondrion"])
        after = _kg_counts(conn)
    assert result.concept_ids == [cell]
    assert result.unmatched == 1
    assert after == before


def test_duplicates_collapse(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        cell = ensure_concept(conn, "Cell", topic, "m1", "p1")
        add_name(conn, cell, "Cyte", None, "match")
        result = resolve_concept_names(
            conn, USER_ID, ["Cell", "cell", "Cyte", "Mitochondrion", "mitochondrion"]
        )
    assert result.concept_ids == [cell]
    assert result.unmatched == 1


def test_kg_row_counts_unchanged_after_resolve(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        ensure_concept(conn, "Cell", topic, "m1", "p1")
        before = _kg_counts(conn)
        resolve_concept_names(conn, USER_ID, ["Cell", "Cyte", "Unknown thing", ""])
        after = _kg_counts(conn)
    assert before == after
