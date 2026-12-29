"""Concept vectors: the text a concept is embedded from, its hash, the stored vector and nearest concepts.

Vectors live in kg_concept_vectors, one row per concept and embedder name. Vectors from embedders
with different names are never compared. Merged concepts are never returned as candidates.
"""

from __future__ import annotations

import hashlib
from typing import Any

import psycopg

from kata_core.graph.identity import canonical_id, concept_name, nearest_live
from kata_core.retrieval.embedder import Embedder

VECTOR_DIMENSIONS = 384


def concept_text(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str:
    """Return the concept name, then each core point as its question and answer, in id order.

    Only shared points (owner_user_id NULL) are used: the vector row is shared by every user, so a
    private point never enters it. Raises LookupError when no concept has `concept_id`.
    """
    name = concept_name(conn, user_id, concept_id)
    points = conn.execute(
        "SELECT question, answer FROM kg_points "
        "WHERE concept_id = %s AND priority = 'core' AND merged_into IS NULL "
        "AND owner_user_id IS NULL ORDER BY id",
        (concept_id,),
    ).fetchall()
    blocks = [name] + [f"{question}\n{answer}" for question, answer in points]
    return "\n\n".join(blocks)


def text_hash(text: str) -> str:
    """Return the SHA-256 hex digest of `text` encoded as UTF-8."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def refresh_vector(
    conn: psycopg.Connection[Any], user_id: int, embedder: Embedder, concept_id: int
) -> None:
    """Embed the concept text and store it, unless the stored hash for this embedder already matches.

    Raises LookupError when no concept has `concept_id` and ValueError when the embedding does not
    have VECTOR_DIMENSIONS values.
    """
    text = concept_text(conn, user_id, concept_id)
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
    conn: psycopg.Connection[Any], user_id: int, embedder: Embedder, concept_id: int, k: int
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
    canonical = canonical_id(conn, user_id, concept_id)
    stored = conn.execute(
        "SELECT embedding FROM kg_concept_vectors WHERE concept_id = %s AND embedder = %s",
        (canonical, embedder.name),
    ).fetchone()
    if stored is None:
        raise LookupError(
            f"no stored vector for concept {canonical} from embedder {embedder.name}; "
            "call refresh_vector first"
        )
    return nearest_live(conn, user_id, embedder.name, stored[0], canonical, k)
