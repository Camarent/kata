"""Graph base upserts (T2): norm, topic path, concept identity and aliases, edges, version rows.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.graph.concepts import upsert_edge, upsert_source
from kata_core.graph.identity import (
    add_name,
    ensure_concept,
    ensure_topic_path,
    lookup_name,
)
from kata_core.graph.reads import live_topic_rows
from kata_core.graph.normalise import norm
from kata_core.storage.users import create_user
from support.concepts import alias_norms, count_concepts, mark_merged, seed_concept
from support.scratch_db import ScratchDatabase


@pytest.fixture
def user_id(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        return create_user(conn, "ana")


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        pytest.param("  Cell   Biology  ", "cell biology", id="collapse-and-casefold"),
        pytest.param("(Mitosis),", "mitosis", id="edge-punctuation"),
        pytest.param("C#", "c#", id="edge-symbol-kept"),
    ],
)
def test_norm_casefolds_collapses_and_strips_edge_punctuation(text: str, expected: str) -> None:
    assert norm(text) == expected


def test_topic_path_twice_returns_same_ids(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        first = ensure_topic_path(conn, ["Biology", "Cells"])
        again = ensure_topic_path(conn, ["Biology", "Cells"])
    assert first == again


def test_topic_sits_under_its_category_node(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        child = ensure_topic_path(conn, ["Biology", "Cells"])
        rows = {row[0]: row for row in live_topic_rows(conn, user_id)}
    category_id = rows[child][1]
    assert category_id < 0
    assert rows[category_id][1:] == (None, "Biology")


def test_one_name_path_is_a_topic_in_the_category_of_that_name(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        rows = {row[0]: row for row in live_topic_rows(conn, user_id)}
    assert rows[topic][2] == "Biology"
    assert rows[rows[topic][1]][2] == "Biology"


def test_concept_by_name_other_case_or_alias_returns_one_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        first = ensure_concept(conn, "Cell", topic, "m1", "p1")
        add_name(conn, first, "Cyte", None, "match")
        by_case = ensure_concept(conn, "cell", topic, "m1", "p1")
        by_alias = ensure_concept(conn, "CYTE", topic, "m1", "p1")
        count = count_concepts(conn)
    assert first == by_case == by_alias
    assert count == 1


def test_name_of_merged_concept_resolves_to_canonical_for_that_user(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        canonical = ensure_concept(conn, "Organ", topic, "m1", "p1")
        loser = ensure_concept(conn, "Tissue", topic, "m1", "p1")
        mark_merged(conn, user_id, loser, canonical)
        found = ensure_concept(conn, "tissue", topic, "m1", "p1")
        resolved = lookup_name(conn, user_id, "tissue")
        names = alias_norms(conn)
    assert found == loser
    assert resolved == canonical
    assert names == []


def test_ensure_concept_returns_the_users_canonical_id_for_the_name_of_a_merged_concept(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        canonical = ensure_concept(conn, "Organ", topic, "m1", "p1")
        loser = ensure_concept(conn, "Tissue", topic, "m1", "p1")
        mark_merged(conn, user_id, loser, canonical)
        found = ensure_concept(conn, "tissue", topic, "m1", "p1", user_id=user_id)
    assert found == canonical


def test_known_concept_name_under_another_topic_keeps_its_one_topic(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        cells = ensure_topic_path(conn, ["Biology", "Cells"])
        exams = ensure_topic_path(conn, ["Exams"])
        concept = ensure_concept(conn, "Membrane", cells, "m1", "p1")
        again = ensure_concept(conn, "Membrane", exams, "m1", "p1")
        row = conn.execute("SELECT topic_id FROM concepts WHERE id = %s", (concept,)).fetchone()
    assert again == concept
    assert row == (cells,)


def test_concept_own_name_is_not_stored_in_name_table(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        ensure_concept(conn, "Cell", topic, "m1", "p1")
        ensure_concept(conn, "cell", topic, "m1", "p1")
        names = alias_norms(conn)
    assert names == []


def test_edge_stores_answer_provenance_when_given(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        cell = seed_concept(conn, "Cell", user_id, topic_path=["Biology"])
        membrane = seed_concept(conn, "Membrane", user_id, topic_path=["Biology"])
        edge = upsert_edge(
            conn,
            membrane,
            cell,
            "part_of",
            None,
            quote="a membrane wraps the cell",
            model="m2",
            prompt_version="p2",
            status="confirmed",
        )
        row = conn.execute(
            "SELECT quote, model, prompt_version, status FROM kg_edges WHERE id = %s", (edge,)
        ).fetchone()
    assert row == ("a membrane wraps the cell", "m2", "p2", "confirmed")


def test_edge_upserted_twice_gives_one_row(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        cell = seed_concept(conn, "Cell", user_id, topic_path=["Biology"])
        membrane = seed_concept(conn, "Membrane", user_id, topic_path=["Biology"])
        first = upsert_edge(conn, membrane, cell, "part_of", None)
        again = upsert_edge(conn, membrane, cell, "part_of", None)
        count = conn.execute("SELECT count(*) FROM kg_edges").fetchone()
    assert first == again
    assert count == (1,)


def test_self_loop_gives_no_row_and_no_error(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        cell = seed_concept(conn, "Cell", user_id, topic_path=["Biology"])
        result = upsert_edge(conn, cell, cell, "related", None)
        count = conn.execute("SELECT count(*) FROM kg_edges").fetchone()
    assert result is None
    assert count == (0,)


def _concept_versions(conn: psycopg.Connection[Any], concept_id: int) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT op, before, after FROM kg_versions WHERE entity = 'concept' AND entity_id = %s "
        "ORDER BY id",
        (concept_id,),
    ).fetchall()


def test_first_insert_writes_one_create_version_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        concept = ensure_concept(conn, "Cell", topic, "m1", "p1")
        versions = _concept_versions(conn, concept)
    assert [row[0] for row in versions] == ["create"]


def test_changed_model_rescan_writes_no_version_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        concept = ensure_concept(conn, "Cell", topic, "m1", "p1")
        ensure_concept(conn, "Cell", topic, "m2", "p1")
        versions = _concept_versions(conn, concept)
    assert [row[0] for row in versions] == ["create"]


def test_identical_rescan_writes_no_version_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        concept = ensure_concept(conn, "Cell", topic, "m1", "p1")
        ensure_concept(conn, "Cell", topic, "m1", "p1")
        versions = _concept_versions(conn, concept)
    assert [row[0] for row in versions] == ["create"]


def test_source_upserted_twice_returns_same_id(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        first = upsert_source(conn, user_id, "page-1", "https://example.org/1", "One")
        again = upsert_source(conn, user_id, "page-1", "https://example.org/1", "Uno")
    assert first == again
