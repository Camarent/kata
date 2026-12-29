"""Graph sources and edges: upserts with stable ids.

Topic and concept identity (names, aliases, merged_into, topics) lives in identity.py.
Rescans only add or update: nothing is deleted.
"""

from __future__ import annotations

from typing import Any

import psycopg


def returned_id(row: tuple[Any, ...] | None) -> int:
    if row is None:
        raise RuntimeError("graph upsert: INSERT ... RETURNING id returned no row")
    return int(row[0])


def upsert_source(
    conn: psycopg.Connection[Any], user_id: int, page_key: str, url: str, title: str
) -> int:
    """Return the id of the source of `page_key` for `user_id`, creating or refreshing it."""
    row = conn.execute(
        "INSERT INTO kg_sources (user_id, page_key, url, title) VALUES (%s, %s, %s, %s) "
        "ON CONFLICT (user_id, page_key) DO UPDATE SET url = EXCLUDED.url, title = EXCLUDED.title "
        "RETURNING id",
        (user_id, page_key, url, title),
    ).fetchone()
    return returned_id(row)


def upsert_edge(
    conn: psycopg.Connection[Any],
    from_id: int,
    to_id: int,
    kind: str,
    source_id: int | None,
    *,
    quote: str | None = None,
    model: str | None = None,
    prompt_version: str | None = None,
    status: str = "auto",
) -> int | None:
    """Return the id of the edge (from, to, kind), creating it once. Returns None for a self-loop, which is skipped.

    `quote`, `model`, `prompt_version` and `status` record the answer that made the edge; they are
    written on creation only. The defaults match a scanned edge.
    """
    if from_id == to_id:
        return None
    # DO UPDATE to itself so RETURNING gives the existing row on a repeat (DO NOTHING returns none).
    row = conn.execute(
        "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind, source_id, quote, model, "
        "prompt_version, status) VALUES (%s, %s, %s, %s, %s, %s, %s, %s) "
        "ON CONFLICT (from_concept_id, to_concept_id, kind) DO UPDATE SET source_id = kg_edges.source_id "
        "RETURNING id",
        (from_id, to_id, kind, source_id, quote, model, prompt_version, status),
    ).fetchone()
    return returned_id(row)
