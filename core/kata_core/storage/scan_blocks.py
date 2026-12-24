"""Concepts extracted from one scanned block, per user and page (migration 0029).

A block's concept set is replaced as a whole on each scan. Every read takes the reading user_id
and never returns another user's row.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

import psycopg


def remember_block_concepts(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str,
    block_hash: str,
    concept_ids: Iterable[int],
    words: Mapping[int, str] | None = None,
) -> None:
    """Replace the concepts of this user's block with `concept_ids`; an empty set clears it.

    `words` maps a concept id to the word it was found under; a concept without an entry stores NULL.
    """
    conn.execute(
        "DELETE FROM scan_block_concepts WHERE user_id = %s AND page_key = %s AND block_hash = %s",
        (user_id, page_key, block_hash),
    )
    for concept_id in sorted(set(concept_ids)):
        word = words.get(concept_id) if words is not None else None
        conn.execute(
            "INSERT INTO scan_block_concepts (user_id, page_key, block_hash, concept_id, word) "
            "VALUES (%s, %s, %s, %s, %s)",
            (user_id, page_key, block_hash, concept_id, word),
        )


def block_concepts(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str,
    block_hash: str,
) -> list[int]:
    """Return the concept ids remembered for this user's block, in ascending order; empty on a miss."""
    rows = conn.execute(
        "SELECT concept_id FROM scan_block_concepts "
        "WHERE user_id = %s AND page_key = %s AND block_hash = %s ORDER BY concept_id",
        (user_id, page_key, block_hash),
    ).fetchall()
    return [int(row[0]) for row in rows]


def page_block_words(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str,
) -> dict[str, dict[int, str | None]]:
    """Return this user's remembered blocks on a page: block hash -> concept id -> word (None when unset)."""
    rows = conn.execute(
        "SELECT block_hash, concept_id, word FROM scan_block_concepts "
        "WHERE user_id = %s AND page_key = %s ORDER BY block_hash, concept_id",
        (user_id, page_key),
    ).fetchall()
    blocks: dict[str, dict[int, str | None]] = {}
    for block_hash, concept_id, word in rows:
        blocks.setdefault(str(block_hash), {})[int(concept_id)] = word
    return blocks
