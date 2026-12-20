"""Concept vectors: the text a concept is embedded from, its hash, the stored vector and nearest concepts.

Vectors live in kg_concept_vectors, one row per concept and embedder name. Vectors from embedders
with different names are never compared. Merged concepts are never returned as candidates.
"""

from __future__ import annotations

import hashlib
from typing import Any

import psycopg

from kata_core.graph.merges import canonical_of
from kata_core.retrieval.embedder import Embedder

VECTOR_DIMENSIONS = 384


def concept_text(conn: psycopg.Connection[Any], concept_id: int) -> str:
    """Return the canonical name, then each core point as its question and answer, in id order.

    Raises LookupError when no concept has `concept_id`.
    """
    name_row = conn.execute("SELECT name FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone()
    if name_row is None:
        raise LookupError(f"no concept with id {concept_id}")
    points = conn.execute(
        "SELECT question, answer FROM kg_points "
        "WHERE concept_id = %s AND priority = 'core' AND merged_into IS NULL "
        "AND owner_user_id IS NULL ORDER BY id",
        (concept_id,),
    ).fetchall()
    blocks = [str(name_row[0])] + [f"{question}\n{answer}" for question, answer in points]
    return "\n\n".join(blocks)


def text_hash(text: str) -> str:
    """Return the SHA-256 hex digest of `text` encoded as UTF-8."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def refresh_vector(conn: psycopg.Connection[Any], embedder: Embedder, concept_id: int) -> None:
    """Embed the concept text and store it, unless the stored hash for this embedder already matches.

    Raises LookupError when no concept has `concept_id` and ValueError when the embedding does not
    have VECTOR_DIMENSIONS values.
    """
    text = concept_text(conn, concept_id)
    digest = text_hash(text)
    stored = conn.execute(
        "SELECT text_hash FROM kg_concept_vectors WHERE concept_id = %s AND embedder = %s",
        (concept_id, embedder.name),
    ).fetchone()
    if stored is not None and stored[0] == digest:
        return
    (vector,) = embedder.embed([text])
    if len(vector) != VECTOR_DIMENSIONS:
        raise ValueError(
            f"embedding of concept {concept_id} has the wrong size: "
            f"expected {VECTOR_DIMENSIONS}, got {len(vector)}"
        )
    conn.execute(
        "INSERT INTO kg_concept_vectors (concept_id, embedder, text_hash, embedding) "
        "VALUES (%s, %s, %s, %s::vector) "
        "ON CONFLICT (concept_id, embedder) DO UPDATE "
        "SET text_hash = EXCLUDED.text_hash, embedding = EXCLUDED.embedding",
        (concept_id, embedder.name, digest, vector),
    )


def nearest(
    conn: psycopg.Connection[Any], embedder: Embedder, concept_id: int, k: int
) -> list[int]:
    """Return up to `k` concept ids most similar to the concept, most similar first.

    The query is the stored vector of the canonical concept `concept_id` resolves to, read from
    kg_concept_vectors for `embedder`; nothing is embedded here. That concept and merged concepts
    are excluded. Only vectors from `embedder` (same name) are candidates.
    Raises ValueError when `k` is below 1, LookupError when the concept does not exist or has no
    stored vector from `embedder` (refresh_vector first).
    """
    if k < 1:
        raise ValueError(f"k must be at least 1, got {k}")
    canonical = canonical_of(conn, "concept", concept_id)
    stored = conn.execute(
        "SELECT embedding FROM kg_concept_vectors WHERE concept_id = %s AND embedder = %s",
        (canonical, embedder.name),
    ).fetchone()
    if stored is None:
        raise LookupError(
            f"no stored vector for concept {canonical} from embedder {embedder.name}; "
            "call refresh_vector first"
        )
    rows = conn.execute(
        "SELECT v.concept_id FROM kg_concept_vectors v "
        "JOIN kg_concepts c ON c.id = v.concept_id "
        "WHERE v.embedder = %s AND c.merged_into IS NULL AND v.concept_id <> %s "
        "ORDER BY v.embedding <=> %s::vector, v.concept_id LIMIT %s",
        (embedder.name, canonical, stored[0], k),
    ).fetchall()
    return [int(row[0]) for row in rows]
