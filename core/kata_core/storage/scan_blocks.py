"""Concepts extracted from one scanned block, per user and page (migration 0029).

A block's concept set is replaced as a whole on each scan. Every read takes the reading user_id
and never returns another user's row.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

import psycopg


def remember_block_concepts(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str,
    block_hash: str,
    concept_ids: Iterable[int],
) -> None:
    """Replace the concepts of this user's block with `concept_ids`; an empty set clears it."""
    conn.execute(
        "DELETE FROM scan_block_concepts WHERE user_id = %s AND page_key = %s AND block_hash = %s",
        (user_id, page_key, block_hash),
    )
    for concept_id in sorted(set(concept_ids)):
        conn.execute(
            "INSERT INTO scan_block_concepts (user_id, page_key, block_hash, concept_id) "
            "VALUES (%s, %s, %s, %s)",
            (user_id, page_key, block_hash, concept_id),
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
