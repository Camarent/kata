"""Canonical concept of a merged concept, per user: a leaf module that imports nothing from kata_core.

Kept apart from concept_merges so that the learning record can read it without a cycle.
"""

from __future__ import annotations

from typing import Any

import psycopg


def canonical_of(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> int:
    """Return the canonical concept of `concept_id` for `user_id`: its active merge target, or itself."""
    row = conn.execute(
        "SELECT canonical_id FROM concept_merges WHERE user_id = %s AND merged_id = %s AND undone_at IS NULL",
        (user_id, concept_id),
    ).fetchone()
    return concept_id if row is None else int(row[0])
