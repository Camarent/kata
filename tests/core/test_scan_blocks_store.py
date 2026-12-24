"""Block concept memory (migration 0029): roundtrip, replace, per-user isolation, cascade."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.storage.scan_blocks import page_block_words, remember_block_concepts
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.scratch_db import ScratchDatabase

PAGE = "https://example.com/a"
BLOCK = "hash-1"


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _concept(conn: psycopg.Connection[Any], label: str) -> int:
    category = ensure_category(conn, "scan-blocks-tests")
    topic = ensure_topic(conn, category, "Python", owner_user_id=None)
    row = conn.execute(
        "INSERT INTO concepts (topic_id, label) VALUES (%s, %s) RETURNING id",
        (topic, label),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _remembered_ids(
    conn: psycopg.Connection[Any], user_id: int, page: str, block: str
) -> list[int]:
    return list(page_block_words(conn, user_id, page).get(block, {}))


def test_remembered_concepts_read_back_in_order(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first = _concept(conn, "Generators")
    second = _concept(conn, "Iterators")
    remember_block_concepts(conn, alice, PAGE, BLOCK, [second, first])
    assert _remembered_ids(conn, alice, PAGE, BLOCK) == sorted([first, second])


def test_unknown_block_reads_empty(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    assert _remembered_ids(conn, alice, PAGE, BLOCK) == []


def test_remember_replaces_the_block_set(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first = _concept(conn, "Generators")
    second = _concept(conn, "Iterators")
    remember_block_concepts(conn, alice, PAGE, BLOCK, [first])
    remember_block_concepts(conn, alice, PAGE, BLOCK, [second])
    assert _remembered_ids(conn, alice, PAGE, BLOCK) == [second]


def test_remember_with_empty_set_clears_the_block(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first = _concept(conn, "Generators")
    remember_block_concepts(conn, alice, PAGE, BLOCK, [first])
    remember_block_concepts(conn, alice, PAGE, BLOCK, [])
    assert _remembered_ids(conn, alice, PAGE, BLOCK) == []


def test_replace_leaves_other_blocks_alone(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first = _concept(conn, "Generators")
    second = _concept(conn, "Iterators")
    remember_block_concepts(conn, alice, PAGE, "hash-1", [first])
    remember_block_concepts(conn, alice, PAGE, "hash-2", [second])
    remember_block_concepts(conn, alice, PAGE, "hash-1", [second])
    assert _remembered_ids(conn, alice, PAGE, "hash-2") == [second]


def test_another_user_sees_no_block_concepts(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    concept = _concept(conn, "Generators")
    remember_block_concepts(conn, alice, PAGE, BLOCK, [concept])
    assert _remembered_ids(conn, bob, PAGE, BLOCK) == []


def test_deleting_concept_cascades_to_block_concepts(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "Generators")
    remember_block_concepts(conn, alice, PAGE, BLOCK, [concept])
    conn.execute("DELETE FROM concepts WHERE id = %s", (concept,))
    assert _remembered_ids(conn, alice, PAGE, BLOCK) == []


def test_remembered_words_read_back_per_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first = _concept(conn, "Generators")
    second = _concept(conn, "Iterators")
    remember_block_concepts(conn, alice, PAGE, BLOCK, [second, first], {first: "generator"})
    assert page_block_words(conn, alice, PAGE) == {BLOCK: {first: "generator", second: None}}


def test_concept_without_words_stores_null(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first = _concept(conn, "Generators")
    remember_block_concepts(conn, alice, PAGE, BLOCK, [first])
    assert page_block_words(conn, alice, PAGE) == {BLOCK: {first: None}}


def test_page_block_words_groups_blocks_and_skips_other_pages(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    first = _concept(conn, "Generators")
    second = _concept(conn, "Iterators")
    remember_block_concepts(conn, alice, PAGE, "hash-1", [first], {first: "generators"})
    remember_block_concepts(conn, alice, PAGE, "hash-2", [second], {second: "iterator"})
    remember_block_concepts(conn, alice, "https://example.com/b", "hash-3", [first])
    assert page_block_words(conn, alice, PAGE) == {
        "hash-1": {first: "generators"},
        "hash-2": {second: "iterator"},
    }


def test_page_block_words_never_returns_another_user(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    concept = _concept(conn, "Generators")
    remember_block_concepts(conn, alice, PAGE, BLOCK, [concept], {concept: "generator"})
    assert page_block_words(conn, bob, PAGE) == {}
