"""Concept name resolver (study): norm and alias matches, merged_into canonical ids, unmatched count.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

import pytest
from kata_core.storage.users import create_user
from kata_core.study.concept_names import resolve_concept_names
from support.concepts import concept_id_by_name, kg_row_counts, mark_merged, seed_concept
from support.scratch_db import ScratchDatabase

TOPIC = ["Biology"]


@pytest.fixture
def user_id(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        return create_user(conn, "alice")


def test_exact_norm_match_resolves_to_concept_id(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        cell = seed_concept(conn, "Cell", user_id, topic_path=TOPIC)
        result = resolve_concept_names(conn, user_id, ["  CELL, "])
        assert concept_id_by_name(conn, user_id, "cell") == cell
    assert result.concept_ids == [cell]
    assert result.unmatched == 0


def test_alias_match_resolves_to_concept_id(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        cell = seed_concept(conn, "Cell", user_id, topic_path=TOPIC, aliases=["Cyte"])
        result = resolve_concept_names(conn, user_id, ["cyte"])
    assert result.concept_ids == [cell]
    assert result.unmatched == 0


def test_merged_concept_resolves_to_canonical_id(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        canonical = seed_concept(conn, "Cell", user_id, topic_path=TOPIC)
        loser = seed_concept(conn, "Cytoplasm sac", user_id, topic_path=TOPIC)
        mark_merged(conn, user_id, loser, canonical)
        result = resolve_concept_names(conn, user_id, ["Cytoplasm sac"])
    assert result.concept_ids == [canonical]
    assert result.unmatched == 0


def test_unknown_name_is_counted_and_not_created(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        cell = seed_concept(conn, "Cell", user_id, topic_path=TOPIC)
        before = kg_row_counts(conn)
        result = resolve_concept_names(conn, user_id, ["Cell", "Mitochondrion"])
        after = kg_row_counts(conn)
    assert result.concept_ids == [cell]
    assert result.unmatched == 1
    assert after == before


def test_duplicates_collapse(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        cell = seed_concept(conn, "Cell", user_id, topic_path=TOPIC, aliases=["Cyte"])
        result = resolve_concept_names(
            conn, user_id, ["Cell", "cell", "Cyte", "Mitochondrion", "mitochondrion"]
        )
    assert result.concept_ids == [cell]
    assert result.unmatched == 1


def test_kg_row_counts_unchanged_after_resolve(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        seed_concept(conn, "Cell", user_id, topic_path=TOPIC)
        before = kg_row_counts(conn)
        resolve_concept_names(conn, user_id, ["Cell", "Cyte", "Unknown thing", ""])
        after = kg_row_counts(conn)
    assert before == after
