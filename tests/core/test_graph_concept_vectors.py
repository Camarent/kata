"""Concept vectors: text and hash, refresh skip and rewrite, nearest candidates by embedder and merge.

Runs against a real Postgres scratch database with the FakeEmbedder; every test gets its own
migrated database.
"""

from __future__ import annotations

import hashlib
from typing import Any

import psycopg
import pytest
from kata_core.graph.concept_vectors import (
    concept_text,
    fill_missing_vectors,
    nearest,
    refresh_vector,
    text_hash,
)
from kata_core.graph.merges import merge
from kata_core.retrieval.embedder import FakeEmbedder
from kata_core.storage.users import create_user
from support.concepts import seed_concept
from support.scratch_db import ScratchDatabase

DIMENSIONS = 384
TOPIC = ["Biology"]


@pytest.fixture
def user_id(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        return create_user(conn, "ana")


def _embedder() -> FakeEmbedder:
    return FakeEmbedder(DIMENSIONS)


def _other_embedder() -> FakeEmbedder:
    other = FakeEmbedder(DIMENSIONS)
    other.name = "other:384"
    return other


def _concept(conn: psycopg.Connection[Any], name: str, user_id: int) -> int:
    return seed_concept(conn, name, user_id, topic_path=TOPIC)


class _CountingEmbedder:
    """Wraps a FakeEmbedder and counts the embed calls it receives."""

    def __init__(self) -> None:
        self._inner = _embedder()
        self.name = self._inner.name
        self.dimensions = DIMENSIONS
        self.calls = 0

    def embed(self, texts: list[str]) -> list[list[float]]:
        self.calls += 1
        return self._inner.embed(texts)


def _point(
    conn: psycopg.Connection[Any],
    concept_id: int,
    question: str,
    priority: str = "core",
    owner_user_id: int | None = None,
) -> int:
    row = conn.execute(
        "INSERT INTO kg_points "
        "(concept_id, question, answer, priority, qtype, identity_key, owner_user_id) "
        "VALUES (%s, %s, %s, %s, 'recall', %s, %s) RETURNING id",
        (concept_id, question, f"answer to {question}", priority, question, owner_user_id),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _stored_distance(conn: psycopg.Connection[Any], concept_id: int, vector: list[float]) -> float:
    row = conn.execute(
        "SELECT embedding <=> %s::vector FROM kg_concept_vectors WHERE concept_id = %s",
        (vector, concept_id),
    ).fetchone()
    assert row is not None
    return float(row[0])


def test_concept_text_is_name_then_core_points_in_id_order(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        concept = _concept(conn, "Organ", user_id)
        _point(conn, concept, "What is a tissue?")
        _point(conn, concept, "What is detail?", priority="detail")
        _point(conn, concept, "What is an organ?")
        text = concept_text(conn, user_id, concept)
    assert text == (
        "Organ\n\nWhat is a tissue?\nanswer to What is a tissue?\n\n"
        "What is an organ?\nanswer to What is an organ?"
    )


def test_concept_text_leaves_out_points_owned_by_a_user(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        concept = _concept(conn, "Organ", user_id)
        _point(conn, concept, "What is an organ?")
        _point(conn, concept, "What is my private note?", owner_user_id=7)
        text = concept_text(conn, user_id, concept)
    assert text == "Organ\n\nWhat is an organ?\nanswer to What is an organ?"


def test_concept_text_includes_the_owners_own_private_point(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        concept = _concept(conn, "Organ", user_id)
        _point(conn, concept, "What is an organ?")
        _point(conn, concept, "What is my private note?", owner_user_id=user_id)
        text = concept_text(conn, user_id, concept)
    assert text == (
        "Organ\n\nWhat is an organ?\nanswer to What is an organ?\n\n"
        "What is my private note?\nanswer to What is my private note?"
    )


def test_refresh_vector_rejects_an_embedding_of_the_wrong_size(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        concept = _concept(conn, "Organ", user_id)
        _point(conn, concept, "What is an organ?")
        with pytest.raises(ValueError, match="expected 384, got 10"):
            refresh_vector(conn, user_id, FakeEmbedder(10), concept)


def test_nearest_embeds_nothing_and_reuses_the_stored_vector(
    db: ScratchDatabase, user_id: int
) -> None:
    counting = _CountingEmbedder()
    with db.connect() as conn:
        organ = _concept(conn, "Organ", user_id)
        tissue = _concept(conn, "Tissue", user_id)
        _point(conn, organ, "What is an organ?")
        _point(conn, tissue, "What is a tissue?")
        refresh_vector(conn, user_id, counting, organ)
        refresh_vector(conn, user_id, _embedder(), tissue)
        result = nearest(conn, user_id, counting, organ, 5)
    assert result == [tissue]
    assert counting.calls == 1


def test_nearest_raises_when_the_concept_has_no_stored_vector(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        organ = _concept(conn, "Organ", user_id)
        _point(conn, organ, "What is an organ?")
        with pytest.raises(LookupError, match="refresh_vector first"):
            nearest(conn, user_id, _embedder(), organ, 5)


def test_text_hash_is_sha256_of_the_utf8_text() -> None:
    assert text_hash("Organ") == hashlib.sha256("Organ".encode()).hexdigest()


def test_refresh_skips_when_hash_is_unchanged(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        concept = _concept(conn, "Organ", user_id)
        _point(conn, concept, "What is an organ?")
        refresh_vector(conn, user_id, _embedder(), concept)
        sentinel = [1.0] + [0.0] * (DIMENSIONS - 1)
        conn.execute(
            "UPDATE kg_concept_vectors SET embedding = %s::vector WHERE concept_id = %s",
            (sentinel, concept),
        )
        refresh_vector(conn, user_id, _embedder(), concept)
        distance = _stored_distance(conn, concept, sentinel)
    assert distance == pytest.approx(0.0, abs=1e-9)


def test_refresh_rewrites_when_points_change(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        concept = _concept(conn, "Organ", user_id)
        _point(conn, concept, "What is an organ?")
        refresh_vector(conn, user_id, _embedder(), concept)
        _point(conn, concept, "What is a tissue?")
        refresh_vector(conn, user_id, _embedder(), concept)
        row = conn.execute(
            "SELECT text_hash FROM kg_concept_vectors WHERE concept_id = %s", (concept,)
        ).fetchone()
        current_text = concept_text(conn, user_id, concept)
        new_vector = _embedder().embed([current_text])[0]
        distance = _stored_distance(conn, concept, new_vector)
    assert row is not None
    assert row[0] == text_hash(current_text)
    assert distance == pytest.approx(0.0, abs=1e-6)


def test_nearest_excludes_the_concept_itself(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        organ = _concept(conn, "Organ", user_id)
        tissue = _concept(conn, "Tissue", user_id)
        _point(conn, organ, "What is an organ?")
        _point(conn, tissue, "What is a tissue?")
        refresh_vector(conn, user_id, _embedder(), organ)
        refresh_vector(conn, user_id, _embedder(), tissue)
        result = nearest(conn, user_id, _embedder(), organ, 5)
    assert result == [tissue]


def test_nearest_skips_merged_concepts_and_resolves_them(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        organ = _concept(conn, "Organ", user_id)
        tissue = _concept(conn, "Tissue", user_id)
        cell = _concept(conn, "Cell", user_id)
        for concept, question in ((organ, "organ"), (tissue, "tissue"), (cell, "cell")):
            _point(conn, concept, question)
            refresh_vector(conn, user_id, _embedder(), concept)
        merge(conn, "concept", tissue, cell, user_id)
        from_organ = nearest(conn, user_id, _embedder(), organ, 5)
        from_cell = nearest(conn, user_id, _embedder(), cell, 5)
    assert from_organ == [tissue]
    assert from_cell == [organ]


def test_nearest_only_compares_vectors_of_the_same_embedder(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        organ = _concept(conn, "Organ", user_id)
        tissue = _concept(conn, "Tissue", user_id)
        other_only = _concept(conn, "Other", user_id)
        _point(conn, organ, "organ")
        _point(conn, tissue, "tissue")
        _point(conn, other_only, "organ")
        refresh_vector(conn, user_id, _embedder(), organ)
        refresh_vector(conn, user_id, _embedder(), tissue)
        refresh_vector(conn, user_id, _other_embedder(), other_only)
        result = nearest(conn, user_id, _embedder(), organ, 5)
    assert result == [tissue]


def test_nearest_rejects_k_below_one(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        organ = _concept(conn, "Organ", user_id)
        with pytest.raises(ValueError, match="k must be at least 1"):
            nearest(conn, user_id, _embedder(), organ, 0)


def test_fill_missing_vectors_is_bounded_and_idempotent(db: ScratchDatabase, user_id: int) -> None:
    counting = _CountingEmbedder()
    with db.connect() as conn:
        alpha = _concept(conn, "Alpha", user_id)
        beta = _concept(conn, "Beta", user_id)
        gamma = _concept(conn, "Gamma", user_id)
        for concept_id, question in ((alpha, "alpha"), (beta, "beta"), (gamma, "gamma")):
            _point(conn, concept_id, question)

        assert fill_missing_vectors(conn, user_id, counting, 2) == 2
        assert counting.calls == 1
        assert conn.execute(
            "SELECT concept_id FROM kg_concept_vectors WHERE embedder = %s ORDER BY concept_id",
            (counting.name,),
        ).fetchall() == [(alpha,), (beta,)]

        assert fill_missing_vectors(conn, user_id, counting, 5) == 1
        assert counting.calls == 2
        assert fill_missing_vectors(conn, user_id, counting, 5) == 0
        assert counting.calls == 2
        assert conn.execute(
            "SELECT concept_id FROM kg_concept_vectors WHERE embedder = %s ORDER BY concept_id",
            (counting.name,),
        ).fetchall() == [(alpha,), (beta,), (gamma,)]


def test_other_embedder_rows_stay(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        organ = _concept(conn, "Organ", user_id)
        tissue = _concept(conn, "Tissue", user_id)
        _point(conn, organ, "organ")
        _point(conn, tissue, "tissue")
        refresh_vector(conn, user_id, _other_embedder(), organ)

        assert fill_missing_vectors(conn, user_id, _embedder(), 5) == 2

        rows = conn.execute(
            "SELECT concept_id, embedder FROM kg_concept_vectors ORDER BY concept_id, embedder"
        ).fetchall()
    assert rows == [(organ, "fake:384"), (organ, "other:384"), (tissue, "fake:384")]
