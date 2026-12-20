"""Graph merges (T4): merge and undo round trips, canonical chains, step demote and promote, refusals.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.graph.concepts import upsert_concept, upsert_edge, upsert_topic_path
from kata_core.graph.merges import canonical_of, demote_step, merge, promote_step, undo_merge
from psycopg import sql
from support.scratch_db import ScratchDatabase

ACTOR = None


def _rows(conn: psycopg.Connection[Any], table: str) -> list[tuple[Any, ...]]:
    return conn.execute(
        sql.SQL("SELECT * FROM {} ORDER BY id").format(sql.Identifier(table))
    ).fetchall()


def _point(conn: psycopg.Connection[Any], concept_id: int, question: str) -> int:
    row = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, %s, 'answer', 'core', 'recall', %s) RETURNING id",
        (concept_id, question, question),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _merge_rows(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT entity, canonical_id, merged_id, undone_at IS NOT NULL FROM kg_merges ORDER BY id"
    ).fetchall()


def _version_ops(conn: psycopg.Connection[Any], entity: str) -> list[str]:
    rows = conn.execute(
        "SELECT op FROM kg_versions WHERE entity = %s ORDER BY id", (entity,)
    ).fetchall()
    return [str(row[0]) for row in rows]


def test_concept_merge_then_undo_leaves_every_concept_row_equal(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        canonical = upsert_concept(conn, "Organ", topic, "m1", "p1")
        loser = upsert_concept(conn, "Tissue", topic, "m1", "p1")
        before = _rows(conn, "kg_concepts")
        merge_id = merge(conn, "concept", canonical, loser, ACTOR)
        undo_merge(conn, "concept", merge_id, ACTOR)
        after = _rows(conn, "kg_concepts")
    assert after == before


def test_point_merge_then_undo_leaves_every_point_row_equal(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        concept = upsert_concept(conn, "Cell", topic, "m1", "p1")
        canonical = _point(conn, concept, "What is a cell?")
        loser = _point(conn, concept, "Define a cell")
        before = _rows(conn, "kg_points")
        merge_id = merge(conn, "point", canonical, loser, ACTOR)
        undo_merge(conn, "point", merge_id, ACTOR)
        after = _rows(conn, "kg_points")
        merges = _merge_rows(conn)
        ops = _version_ops(conn, "point")
    assert after == before
    assert merges == [("point", canonical, loser, True)]
    assert ops == ["merge", "undo"]


def test_topic_merge_then_undo_leaves_every_topic_row_equal(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        canonical = upsert_topic_path(conn, ["Biology"])
        loser = upsert_topic_path(conn, ["Life science"])
        before = _rows(conn, "kg_topics")
        merge_id = merge(conn, "topic", canonical, loser, ACTOR)
        undo_merge(conn, "topic", merge_id, ACTOR)
        after = _rows(conn, "kg_topics")
        merges = _merge_rows(conn)
        ops = _version_ops(conn, "topic")
    assert after == before
    assert merges == [("topic", canonical, loser, True)]
    assert ops == ["create", "create", "merge", "undo"]


def test_undo_keeps_merge_row_and_writes_merge_and_undo_versions(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        canonical = upsert_concept(conn, "Organ", topic, "m1", "p1")
        loser = upsert_concept(conn, "Tissue", topic, "m1", "p1")
        merge_id = merge(conn, "concept", canonical, loser, ACTOR)
        undo_merge(conn, "concept", merge_id, ACTOR)
        merges = _merge_rows(conn)
        ops = _version_ops(conn, "concept")
    assert merges == [("concept", canonical, loser, True)]
    assert ops == ["create", "create", "merge", "undo"]


def test_merge_with_answer_fields_stores_quote_model_and_prompt_version(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        canonical = upsert_concept(conn, "Organ", [], topic, "m1", "p1")
        loser = upsert_concept(conn, "Tissue", [], topic, "m1", "p1")
        merge_id = merge(
            conn,
            "concept",
            canonical,
            loser,
            ACTOR,
            quote="A tissue is a group of cells.",
            model="m2",
            prompt_version="p2",
        )
        stored = conn.execute(
            "SELECT quote, model, prompt_version FROM kg_merges WHERE id = %s", (merge_id,)
        ).fetchone()
        undo_merge(conn, "concept", merge_id, ACTOR)
        merges = _merge_rows(conn)
        merged_into = conn.execute(
            "SELECT merged_into FROM kg_concepts WHERE id = %s", (loser,)
        ).fetchone()
    assert stored == ("A tissue is a group of cells.", "m2", "p2")
    assert merges == [("concept", canonical, loser, True)]
    assert merged_into == (None,)


def test_merge_without_answer_fields_stores_null(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        canonical = upsert_concept(conn, "Organ", [], topic, "m1", "p1")
        loser = upsert_concept(conn, "Tissue", [], topic, "m1", "p1")
        merge_id = merge(conn, "concept", canonical, loser, ACTOR)
        stored = conn.execute(
            "SELECT quote, model, prompt_version FROM kg_merges WHERE id = %s", (merge_id,)
        ).fetchone()
    assert stored == (None, None, None)


def test_canonical_of_follows_chain_a_to_b_to_c(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        a = upsert_concept(conn, "Alpha", topic, "m1", "p1")
        b = upsert_concept(conn, "Beta", topic, "m1", "p1")
        c = upsert_concept(conn, "Gamma", topic, "m1", "p1")
        merge(conn, "concept", b, a, ACTOR)
        merge(conn, "concept", c, b, ACTOR)
        found = canonical_of(conn, "concept", a)
        middle = canonical_of(conn, "concept", b)
        top = canonical_of(conn, "concept", c)
    assert (found, middle, top) == (c, c, c)


def test_demote_then_promote_keeps_step_point_ids_and_concept_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        process = upsert_concept(conn, "Mitosis", topic, "m1", "p1")
        step = upsert_concept(conn, "Prophase", topic, "m1", "p1")
        upsert_edge(conn, step, process, "part_of", None)
        first = _point(conn, step, "What happens in prophase?")
        second = _point(conn, step, "Why does prophase come first?")
        points_before = conn.execute(
            "SELECT id, concept_id FROM kg_points WHERE concept_id = %s ORDER BY id", (step,)
        ).fetchall()
        demote_step(conn, step, process, ACTOR)
        promote_step(conn, step, ACTOR)
        points_after = conn.execute(
            "SELECT id, concept_id FROM kg_points WHERE concept_id = %s ORDER BY id", (step,)
        ).fetchall()
        step_target = canonical_of(conn, "concept", step)
    assert points_before == points_after == [(first, step), (second, step)]
    assert step_target == step


def test_promote_without_demote_raises_lookup_error(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        step = upsert_concept(conn, "Prophase", topic, "m1", "p1")
        with pytest.raises(LookupError, match="no active merge"):
            promote_step(conn, step, ACTOR)


def test_self_merge_raises_value_error_and_changes_no_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        a = upsert_concept(conn, "Alpha", topic, "m1", "p1")
        concepts_before = _rows(conn, "kg_concepts")
        versions_before = _rows(conn, "kg_versions")
        with pytest.raises(ValueError, match="into itself"):
            merge(conn, "concept", a, a, ACTOR)
        concepts_after = _rows(conn, "kg_concepts")
        versions_after = _rows(conn, "kg_versions")
        merges_after = _merge_rows(conn)
    assert concepts_after == concepts_before
    assert versions_after == versions_before
    assert merges_after == []


def test_merge_into_merged_row_raises_value_error_and_changes_no_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        a = upsert_concept(conn, "Alpha", topic, "m1", "p1")
        b = upsert_concept(conn, "Beta", topic, "m1", "p1")
        c = upsert_concept(conn, "Gamma", topic, "m1", "p1")
        merge(conn, "concept", b, a, ACTOR)
        concepts_before = _rows(conn, "kg_concepts")
        merges_before = _merge_rows(conn)
        versions_before = _rows(conn, "kg_versions")
        with pytest.raises(ValueError, match="merge into its canonical"):
            merge(conn, "concept", a, c, ACTOR)
        concepts_after = _rows(conn, "kg_concepts")
        merges_after = _merge_rows(conn)
        versions_after = _rows(conn, "kg_versions")
    assert concepts_after == concepts_before
    assert versions_after == versions_before
    assert merges_after == merges_before


def test_second_active_merge_of_loser_raises_value_error_and_changes_no_row(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        a = upsert_concept(conn, "Alpha", topic, "m1", "p1")
        b = upsert_concept(conn, "Beta", topic, "m1", "p1")
        c = upsert_concept(conn, "Gamma", topic, "m1", "p1")
        merge(conn, "concept", b, a, ACTOR)
        concepts_before = _rows(conn, "kg_concepts")
        merges_before = _merge_rows(conn)
        versions_before = _rows(conn, "kg_versions")
        with pytest.raises(ValueError, match="already has an active merge"):
            merge(conn, "concept", c, a, ACTOR)
        concepts_after = _rows(conn, "kg_concepts")
        merges_after = _merge_rows(conn)
        versions_after = _rows(conn, "kg_versions")
    assert concepts_after == concepts_before
    assert versions_after == versions_before
    assert merges_after == merges_before


def test_insert_race_unique_violation_becomes_value_error(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        a = upsert_concept(conn, "Alpha", topic, "m1", "p1")
        b = upsert_concept(conn, "Beta", topic, "m1", "p1")
        c = upsert_concept(conn, "Gamma", topic, "m1", "p1")
        merge(conn, "concept", b, a, ACTOR)
        merges_before = _merge_rows(conn)
        # Hide the active merge from the SELECT check so the unique index is the only guard.
        monkeypatch.setattr("kata_core.graph.merges._merged_into", lambda *_args: None)
        with pytest.raises(ValueError, match="already has an active merge"):
            merge(conn, "concept", c, a, ACTOR)
        merges_after = _merge_rows(conn)
    assert merges_after == merges_before
