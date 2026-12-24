"""Migration 0036 adds kg_concept_vectors against a real Postgres: apply, roll back, re-apply."""

from __future__ import annotations

from pathlib import Path

import pytest
from kata_core.storage.provision import migrate, rollback
from support.scratch_db import ScratchDatabase

TABLE = "kg_concept_vectors"
VERSION = "0036_concept_vectors"
MATCHING_VERSION = "0037_concept_matching"
PLANNING_BUDGET_VERSION = "0038_drop_planning_budget"
SCAN_BLOCK_WORD_VERSION = "0039_scan_block_word"


def _tables(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
        ).fetchall()
    return {row[0] for row in rows}


def _index_names(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = %s",
            (TABLE,),
        ).fetchall()
    return {row[0] for row in rows}


def _index_def(db: ScratchDatabase, name: str) -> str:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = %s",
            (name,),
        ).fetchone()
    assert row is not None
    return row[0]


def _constraint_defs(db: ScratchDatabase) -> list[tuple[str, str]]:
    # contype 'p' is the primary key, 'f' a foreign key; pg_get_constraintdef spells out columns.
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT contype, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conrelid = %s::regclass",
            (TABLE,),
        ).fetchall()
    return [(row[0], row[1]) for row in rows]


def test_migration_0036_creates_concept_vectors_with_hnsw_index(db: ScratchDatabase) -> None:
    # The db fixture has already applied every migration, 0036 included.
    assert TABLE in _tables(db)
    assert "kg_concept_vectors_hnsw_idx" in _index_names(db)
    # Cosine opclass is the contract: an L2 or inner-product index would rank differently.
    indexdef = _index_def(db, "kg_concept_vectors_hnsw_idx")
    assert "USING hnsw" in indexdef
    assert "vector_cosine_ops" in indexdef


def test_migration_0036_pins_primary_key_and_foreign_key(db: ScratchDatabase) -> None:
    defs = _constraint_defs(db)
    assert ("p", "PRIMARY KEY (concept_id, embedder)") in defs
    foreign = [text for kind, text in defs if kind == "f"]
    assert any(
        text.startswith("FOREIGN KEY (concept_id) REFERENCES kg_concepts(") for text in foreign
    )


def test_migration_0036_embedding_column_is_vector_384(db: ScratchDatabase) -> None:
    # 384 is the retrieval dimensions default; a different width must fail here.
    with db.connect() as conn:
        row = conn.execute(
            "SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a "
            "WHERE a.attrelid = %s::regclass AND a.attname = 'embedding'",
            (TABLE,),
        ).fetchone()
    assert row is not None
    assert row[0] == "vector(384)"


def test_migration_0036_reapply_is_a_no_op(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert migrate(conn) == []
    assert TABLE in _tables(db)


def test_migration_0036_rollback_drops_table_and_reapply_restores_it(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        # 0037, 0038 and 0039 are applied on top of 0036: revert them first.
        assert rollback(conn) == SCAN_BLOCK_WORD_VERSION
        assert rollback(conn) == PLANNING_BUDGET_VERSION
        assert rollback(conn) == MATCHING_VERSION
        assert rollback(conn) == VERSION

    assert TABLE not in _tables(db)

    with db.connect() as conn:
        assert migrate(conn) == [
            VERSION,
            MATCHING_VERSION,
            PLANNING_BUDGET_VERSION,
            SCAN_BLOCK_WORD_VERSION,
        ]

    assert TABLE in _tables(db)
    assert "kg_concept_vectors_hnsw_idx" in _index_names(db)


def test_migration_0036_rollback_without_down_script_changes_nothing(
    db: ScratchDatabase, tmp_path: Path
) -> None:
    # A migrations dir with no down scripts: rollback must refuse before touching the schema.
    with db.connect() as conn:
        with pytest.raises(FileNotFoundError):
            rollback(conn, tmp_path)

    assert TABLE in _tables(db)
