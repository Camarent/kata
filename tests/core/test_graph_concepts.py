"""Graph base upserts (T2): norm, topic path, concept identity and aliases, edges, version rows.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.graph.concepts import (
    upsert_concept,
    upsert_edge,
    upsert_source,
    upsert_topic_path,
)
from kata_core.graph.normalise import norm
from support.scratch_db import ScratchDatabase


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
        first = upsert_topic_path(conn, ["Biology", "Cells"])
        again = upsert_topic_path(conn, ["Biology", "Cells"])
    assert first == again


def test_topic_child_parent_is_the_parent_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        child = upsert_topic_path(conn, ["Biology", "Cells"])
        parent_row = conn.execute(
            "SELECT parent_id FROM kg_topics WHERE id = %s", (child,)
        ).fetchone()
        biology = upsert_topic_path(conn, ["Biology"])
    assert parent_row == (biology,)


def test_concept_by_name_other_case_or_alias_returns_one_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        first = upsert_concept(conn, "Cell", ["Cyte"], topic, "m1", "p1")
        by_case = upsert_concept(conn, "cell", [], topic, "m1", "p1")
        by_alias = upsert_concept(conn, "CYTE", [], topic, "m1", "p1")
        count = conn.execute("SELECT count(*) FROM kg_concepts").fetchone()
    assert first == by_case == by_alias
    assert count == (1,)


def test_concept_with_merged_into_returns_canonical_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        canonical = upsert_concept(conn, "Organ", [], topic, "m1", "p1")
        loser = upsert_concept(conn, "Tissue", [], topic, "m1", "p1")
        conn.execute("UPDATE kg_concepts SET merged_into = %s WHERE id = %s", (canonical, loser))
        found = upsert_concept(conn, "tissue", [], topic, "m1", "p1")
    assert found == canonical


def test_concept_sits_under_two_topics(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        cells = upsert_topic_path(conn, ["Biology", "Cells"])
        exams = upsert_topic_path(conn, ["Exams"])
        concept = upsert_concept(conn, "Membrane", [], cells, "m1", "p1")
        again = upsert_concept(conn, "Membrane", [], exams, "m1", "p1")
        links = conn.execute(
            "SELECT topic_id FROM kg_concept_topics WHERE concept_id = %s ORDER BY topic_id",
            (concept,),
        ).fetchall()
    assert again == concept
    assert sorted(row[0] for row in links) == sorted([cells, exams])


def test_alias_row_is_stored(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        concept = upsert_concept(conn, "Cell", ["Cyte", "  cyte "], topic, "m1", "p1")
        aliases = conn.execute(
            "SELECT norm_alias FROM kg_aliases WHERE concept_id = %s", (concept,)
        ).fetchall()
    assert aliases == [("cyte",)]


def test_edge_upserted_twice_gives_one_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        cell = upsert_concept(conn, "Cell", [], topic, "m1", "p1")
        membrane = upsert_concept(conn, "Membrane", [], topic, "m1", "p1")
        first = upsert_edge(conn, membrane, cell, "part_of", None)
        again = upsert_edge(conn, membrane, cell, "part_of", None)
        count = conn.execute("SELECT count(*) FROM kg_edges").fetchone()
    assert first == again
    assert count == (1,)


def test_self_loop_gives_no_row_and_no_error(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        cell = upsert_concept(conn, "Cell", [], topic, "m1", "p1")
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
        topic = upsert_topic_path(conn, ["Biology"])
        concept = upsert_concept(conn, "Cell", [], topic, "m1", "p1")
        versions = _concept_versions(conn, concept)
    assert [row[0] for row in versions] == ["create"]


def test_changed_model_writes_update_row_with_before_and_after(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        concept = upsert_concept(conn, "Cell", [], topic, "m1", "p1")
        upsert_concept(conn, "Cell", [], topic, "m2", "p1")
        versions = _concept_versions(conn, concept)
    assert [row[0] for row in versions] == ["create", "update"]
    assert versions[1][1] == {"model": "m1"}
    assert versions[1][2] == {"model": "m2"}


def test_identical_rescan_writes_no_version_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        concept = upsert_concept(conn, "Cell", [], topic, "m1", "p1")
        upsert_concept(conn, "Cell", [], topic, "m1", "p1")
        versions = _concept_versions(conn, concept)
    assert [row[0] for row in versions] == ["create"]


def test_source_upserted_twice_returns_same_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = conn.execute(
            "INSERT INTO users (name) VALUES ('graph-user') RETURNING id"
        ).fetchone()
        assert user is not None
        first = upsert_source(conn, int(user[0]), "page-1", "https://example.org/1", "One")
        again = upsert_source(conn, int(user[0]), "page-1", "https://example.org/1", "Uno")
    assert first == again
