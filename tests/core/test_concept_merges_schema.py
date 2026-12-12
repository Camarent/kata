"""Migration 0031: concept_merges and concept_merge_rejected."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.scratch_db import ScratchDatabase


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _concept(conn: psycopg.Connection[Any], label: str) -> int:
    category = ensure_category(conn, "merge-tests")
    topic = ensure_topic(conn, category, "Python", owner_user_id=None)
    row = conn.execute(
        "INSERT INTO concepts (topic_id, label) VALUES (%s, %s) RETURNING id",
        (topic, label),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _merge(
    conn: psycopg.Connection[Any],
    user_id: int,
    canonical_id: int,
    merged_id: int,
    undone: bool = False,
) -> None:
    conn.execute(
        "INSERT INTO concept_merges (user_id, canonical_id, merged_id, score, undone_at) "
        "VALUES (%s, %s, %s, 0.97, CASE WHEN %s THEN now() END)",
        (user_id, canonical_id, merged_id, undone),
    )


def _count(conn: psycopg.Connection[Any], table: str) -> int:
    row = conn.execute(f"SELECT count(*) FROM {table}").fetchone()
    assert row is not None
    return int(row[0])


def test_merge_tables_exist(conn: psycopg.Connection[Any]) -> None:
    for table in ("concept_merges", "concept_merge_rejected"):
        row = conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()
        assert row is not None
        assert row[0] is not None, table


def test_second_active_merge_of_same_concept_rejected(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Generators")
    other = _concept(conn, "Iterators")
    merged = _concept(conn, "Generator functions")
    _merge(conn, alice, canonical, merged)
    with pytest.raises(psycopg.errors.UniqueViolation), conn.transaction():
        _merge(conn, alice, other, merged)


def test_undone_merge_allows_new_active_merge(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Generators")
    other = _concept(conn, "Iterators")
    merged = _concept(conn, "Generator functions")
    _merge(conn, alice, canonical, merged, undone=True)
    _merge(conn, alice, other, merged)
    assert _count(conn, "concept_merges") == 2


def test_same_concept_merged_for_other_user_allowed(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    canonical = _concept(conn, "Generators")
    merged = _concept(conn, "Generator functions")
    _merge(conn, alice, canonical, merged)
    _merge(conn, bob, canonical, merged)
    assert _count(conn, "concept_merges") == 2


def test_self_merge_rejected(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "Generators")
    with pytest.raises(psycopg.errors.CheckViolation), conn.transaction():
        _merge(conn, alice, concept, concept)


def test_rejected_pair_must_be_ordered(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    low = _concept(conn, "Generators")
    high = _concept(conn, "Iterators")
    with pytest.raises(psycopg.errors.CheckViolation), conn.transaction():
        conn.execute(
            "INSERT INTO concept_merge_rejected (user_id, low_id, high_id) VALUES (%s, %s, %s)",
            (alice, high, low),
        )
    conn.execute(
        "INSERT INTO concept_merge_rejected (user_id, low_id, high_id) VALUES (%s, %s, %s)",
        (alice, low, high),
    )
    assert _count(conn, "concept_merge_rejected") == 1


def test_deleting_concept_cascades_to_merges(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Generators")
    merged = _concept(conn, "Generator functions")
    _merge(conn, alice, canonical, merged)
    conn.execute("DELETE FROM concepts WHERE id = %s", (merged,))
    assert _count(conn, "concept_merges") == 0
