"""Migration 0033 adds the kg_ graph tables; checks run against a real Postgres."""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.storage.provision import MIGRATIONS_TABLE, migrate, rollback
from support.scratch_db import ScratchDatabase

VERSION = "0033_kata_graph"
PREVIOUS_VERSION = "0032_quiz_allowed_source"
LATEST_VERSION = "0034_study_core"
NEWEST_VERSION = "0035_study_goals"
VECTORS_VERSION = "0036_concept_vectors"
MATCHING_VERSION = "0037_concept_matching"
PLANNING_BUDGET_VERSION = "0038_drop_planning_budget"
SCAN_BLOCK_WORD_VERSION = "0039_scan_block_word"

# Each case: an INSERT with %(value)s in the enum column, a value the CHECK refuses, and one it accepts.
# Named parameters: user, concept, other, source, topic come from _seed.
ENUM_CASES = [
    pytest.param(
        "INSERT INTO kg_sources (user_id, page_key, url, trust) VALUES (%(user)s, 'p2', 'u2', %(value)s)",
        "ultra",
        "high",
        id="kg_sources.trust",
    ),
    pytest.param(
        "INSERT INTO kg_concepts (name, norm_name, trust) VALUES ('Organ', 'organ', %(value)s)",
        "certain",
        "solid",
        id="kg_concepts.trust",
    ),
    pytest.param(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%(concept)s, 'q1', 'a', %(value)s, 'recall', 'k1')",
        "urgent",
        "core",
        id="kg_points.priority",
    ),
    pytest.param(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%(concept)s, 'q2', 'a', 'core', %(value)s, 'k2')",
        "quiz",
        "compare",
        id="kg_points.qtype",
    ),
    pytest.param(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key, trust) "
        "VALUES (%(concept)s, 'q3', 'a', 'core', 'recall', 'k3', %(value)s)",
        "maybe",
        "solid",
        id="kg_points.trust",
    ),
    pytest.param(
        "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) "
        "VALUES (%(concept)s, %(other)s, %(value)s)",
        "causes",
        "requires",
        id="kg_edges.kind",
    ),
    pytest.param(
        "INSERT INTO kg_merges (entity, canonical_id, merged_id) VALUES (%(value)s, 1, 2)",
        "user",
        "topic",
        id="kg_merges.entity",
    ),
    pytest.param(
        "INSERT INTO kg_versions (entity, entity_id, op) VALUES (%(value)s, 1, 'create')",
        "source",
        "point",
        id="kg_versions.entity",
    ),
    pytest.param(
        "INSERT INTO kg_versions (entity, entity_id, op) VALUES ('point', 1, %(value)s)",
        "delete",
        "undo",
        id="kg_versions.op",
    ),
]


def _seed(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Insert one user, source, topic and two concepts; return their ids by name."""
    user = conn.execute("INSERT INTO users (name) VALUES ('graph-user') RETURNING id").fetchone()
    assert user is not None
    source = conn.execute(
        "INSERT INTO kg_sources (user_id, page_key, url) VALUES (%s, 'page-1', 'https://example.org/1') "
        "RETURNING id",
        (user[0],),
    ).fetchone()
    topic = conn.execute(
        "INSERT INTO kg_topics (name, norm_name) VALUES ('Biology', 'biology') RETURNING id"
    ).fetchone()
    concept = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Cell', 'cell') RETURNING id"
    ).fetchone()
    other = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Membrane', 'membrane') RETURNING id"
    ).fetchone()
    assert source is not None and topic is not None and concept is not None and other is not None
    return {
        "user": int(user[0]),
        "source": int(source[0]),
        "topic": int(topic[0]),
        "concept": int(concept[0]),
        "other": int(other[0]),
    }


def _kg_tables(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = 'public' AND starts_with(table_name, 'kg_')"
        ).fetchall()
    return {row[0] for row in rows}


def _kg_columns(db: ScratchDatabase) -> list[tuple[Any, ...]]:
    with db.connect() as conn:
        return conn.execute(
            "SELECT table_name, column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns "
            "WHERE table_schema = 'public' AND starts_with(table_name, 'kg_') "
            "ORDER BY table_name, column_name"
        ).fetchall()


def _applied_versions(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(f"SELECT version FROM {MIGRATIONS_TABLE}").fetchall()
    return {str(row[0]) for row in rows}


@pytest.mark.parametrize(("sql_text", "bad", "good"), ENUM_CASES)
def test_enum_check_refuses_bad_value_and_accepts_good(
    db: ScratchDatabase, sql_text: str, bad: str, good: str
) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        with pytest.raises(psycopg.errors.CheckViolation):
            with conn.transaction():
                conn.execute(sql_text, {**seed, "value": bad})
        with conn.transaction():
            conn.execute(sql_text, {**seed, "value": good})


def test_edge_refuses_self_loop(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        with pytest.raises(psycopg.errors.CheckViolation):
            with conn.transaction():
                conn.execute(
                    "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) "
                    "VALUES (%(concept)s, %(concept)s, 'related')",
                    seed,
                )


def test_edge_refuses_duplicate_from_to_kind(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        insert = (
            "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) "
            "VALUES (%(concept)s, %(other)s, 'part_of')"
        )
        conn.execute(insert, seed)
        with pytest.raises(psycopg.errors.UniqueViolation):
            with conn.transaction():
                conn.execute(insert, seed)


def test_merge_refuses_second_active_row_and_accepts_undone(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO kg_merges (entity, canonical_id, merged_id) VALUES ('concept', 1, 2)"
        )
        with pytest.raises(psycopg.errors.UniqueViolation):
            with conn.transaction():
                conn.execute(
                    "INSERT INTO kg_merges (entity, canonical_id, merged_id) "
                    "VALUES ('concept', 3, 2)"
                )
        conn.execute(
            "INSERT INTO kg_merges (entity, canonical_id, merged_id, undone_at) "
            "VALUES ('concept', 3, 2, now())"
        )


def test_rollback_drops_kg_tables_and_reapply_restores_columns(db: ScratchDatabase) -> None:
    columns_before = _kg_columns(db)
    assert _kg_tables(db)

    with db.connect() as conn:
        # 0034 to 0039 are applied on top of this graph migration: revert them first.
        assert rollback(conn) == SCAN_BLOCK_WORD_VERSION
        assert rollback(conn) == PLANNING_BUDGET_VERSION
        assert rollback(conn) == MATCHING_VERSION
        assert rollback(conn) == VECTORS_VERSION
        assert rollback(conn) == NEWEST_VERSION
        assert rollback(conn) == LATEST_VERSION
        assert rollback(conn) == VERSION

    assert _kg_tables(db) == set()
    applied = _applied_versions(db)
    assert VERSION not in applied
    assert PREVIOUS_VERSION in applied

    with db.connect() as conn:
        assert migrate(conn) == [
            VERSION,
            LATEST_VERSION,
            NEWEST_VERSION,
            VECTORS_VERSION,
            MATCHING_VERSION,
            PLANNING_BUDGET_VERSION,
            SCAN_BLOCK_WORD_VERSION,
        ]

    assert _kg_columns(db) == columns_before


def test_kata_graph_reapply_is_a_no_op(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert migrate(conn) == []
    assert _kg_tables(db)
