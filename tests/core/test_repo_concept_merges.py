"""Concept merges: record, undo, canonical lookup and effective state, against a real migrated Postgres."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.storage.concept_merges import (
    active_merges_of,
    canonical_of,
    effective_state,
    is_rejected,
    record_merge,
    undo_merge,
)
from kata_core.storage.concepts import create_concept, list_concept_marks_detail, set_concept_mark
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


def _topic(conn: psycopg.Connection[Any], label: str) -> int:
    category = ensure_category(conn, "merge-tests")
    return ensure_topic(conn, category, label)


def _concept_rows(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT id, topic_id, label, owner_user_id FROM concepts ORDER BY id"
    ).fetchall()


def test_record_merge_points_merged_at_canonical(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    merge = record_merge(conn, alice, canonical, merged, 0.91)
    assert canonical_of(conn, alice, merged) == canonical
    assert canonical_of(conn, alice, canonical) == canonical
    assert active_merges_of(conn, alice, canonical) == [(merge, "TCP handshake")]


def test_record_merge_is_private_to_its_user(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    record_merge(conn, alice, canonical, merged, 0.9)
    assert canonical_of(conn, bob, merged) == merged
    assert active_merges_of(conn, bob, canonical) == []


def test_record_merge_rejects_same_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = create_concept(conn, _topic(conn, "networking"), "Three-way handshake")
    with pytest.raises(ValueError, match="itself"):
        record_merge(conn, alice, concept, concept, 0.9)


def test_record_merge_rejects_different_topics(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = create_concept(conn, _topic(conn, "networking"), "Three-way handshake")
    merged = create_concept(conn, _topic(conn, "databases"), "Two-phase commit")
    with pytest.raises(ValueError, match="different topics"):
        record_merge(conn, alice, canonical, merged, 0.9)


def test_record_merge_rejects_invisible_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    private = create_concept(conn, topic, "TCP handshake", owner_user_id=bob)
    with pytest.raises(LookupError):
        record_merge(conn, alice, canonical, private, 0.9)


def test_record_merge_rejects_merged_concept_that_is_canonical(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    first = create_concept(conn, topic, "Three-way handshake")
    second = create_concept(conn, topic, "TCP handshake")
    third = create_concept(conn, topic, "SYN-ACK")
    record_merge(conn, alice, first, second, 0.9)
    with pytest.raises(ValueError, match="do not chain"):
        record_merge(conn, alice, third, first, 0.9)


def test_record_merge_rejects_canonical_that_is_merged(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    first = create_concept(conn, topic, "Three-way handshake")
    second = create_concept(conn, topic, "TCP handshake")
    third = create_concept(conn, topic, "SYN-ACK")
    record_merge(conn, alice, first, second, 0.9)
    with pytest.raises(ValueError, match="do not chain"):
        record_merge(conn, alice, second, third, 0.9)


def test_undo_merge_sets_undone_and_rejects_pair(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    merge = record_merge(conn, alice, canonical, merged, 0.9)
    undo_merge(conn, alice, merge)
    undone_at = conn.execute(
        "SELECT undone_at FROM concept_merges WHERE id = %s", (merge,)
    ).fetchone()
    assert undone_at is not None and undone_at[0] is not None
    assert canonical_of(conn, alice, merged) == merged
    assert is_rejected(conn, alice, merged, canonical)
    assert is_rejected(conn, alice, canonical, merged)


def test_undo_merge_is_idempotent(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    merge = record_merge(conn, alice, canonical, merged, 0.9)
    undo_merge(conn, alice, merge)
    undo_merge(conn, alice, merge)
    count = conn.execute(
        "SELECT count(*) FROM concept_merge_rejected WHERE user_id = %s", (alice,)
    ).fetchone()
    assert count == (1,)


def test_undo_merge_rejects_other_users_merge(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    merge = record_merge(conn, alice, canonical, merged, 0.9)
    with pytest.raises(LookupError):
        undo_merge(conn, bob, merge)
    assert canonical_of(conn, alice, merged) == canonical


def test_re_record_after_undo_raises(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    merge = record_merge(conn, alice, canonical, merged, 0.9)
    undo_merge(conn, alice, merge)
    with pytest.raises(ValueError, match="rejected"):
        record_merge(conn, alice, canonical, merged, 0.9)


def test_merge_and_undo_leave_marks_and_concepts_unchanged(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    set_concept_mark(conn, alice, canonical, "known")
    set_concept_mark(conn, alice, merged, "learning")
    marks_before = list_concept_marks_detail(conn, alice)
    concepts_before = _concept_rows(conn)
    merge = record_merge(conn, alice, canonical, merged, 0.9)
    # The merged line now shows the canonical state, so only the lines themselves are compared.
    assert [row[0] for row in list_concept_marks_detail(conn, alice)] == [
        row[0] for row in marks_before
    ]
    assert _concept_rows(conn) == concepts_before
    undo_merge(conn, alice, merge)
    assert list_concept_marks_detail(conn, alice) == marks_before
    assert _concept_rows(conn) == concepts_before


def test_effective_state_prefers_canonical_mark(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    set_concept_mark(conn, alice, canonical, "known")
    set_concept_mark(conn, alice, merged, "learning")
    record_merge(conn, alice, canonical, merged, 0.9)
    assert effective_state(conn, alice, merged) == "known"
    assert effective_state(conn, alice, canonical) == "known"


def test_effective_state_falls_back_to_merged_mark(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    set_concept_mark(conn, alice, merged, "learning")
    record_merge(conn, alice, canonical, merged, 0.9)
    assert effective_state(conn, alice, merged) == "learning"


def test_effective_state_is_none_without_marks(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    record_merge(conn, alice, canonical, merged, 0.9)
    assert effective_state(conn, alice, merged) is None
    assert effective_state(conn, alice, canonical) is None
