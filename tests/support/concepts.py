"""Concept seeds for tests: the one test place that knows the concept tables.

Seeds go through identity.py (ensure_topic_path, ensure_concept, add_name), so a seeded row is
written the way the scan writes it. Each seed names the user it is for; that user's users row must
exist first, so the test inserts or signs in the user before it seeds.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import psycopg
from kata_core.graph.identity import add_name, ensure_concept, ensure_topic_path, lookup_name
from kata_core.graph.normalise import norm

SEED_MODEL = "test-model"
SEED_PROMPT_VERSION = "test-prompt"
SEED_TOPIC = ("Test category", "Test topic")
CONCEPT_TABLES = (
    "categories",
    "topics",
    "concepts",
    "concept_aliases",
    "concept_merges",
    "kg_versions",
)


def seed_concept(
    conn: psycopg.Connection[Any],
    name: str,
    user_id: int,
    topic_path: Sequence[str] = SEED_TOPIC,
    aliases: Sequence[str] = (),
) -> int:
    """Create (or resolve) the concept `name` under `topic_path` for `user_id`; return its id.

    Raises ValueError when `user_id` has no users row.
    """
    require_user(conn, user_id)
    topic_id = ensure_topic_path(conn, topic_path)
    concept_id = ensure_concept(conn, name, topic_id, SEED_MODEL, SEED_PROMPT_VERSION, None, user_id=user_id)
    for alias in aliases:
        add_name(conn, concept_id, alias, None, "scan")
    return concept_id


def concept_id_by_name(conn: psycopg.Connection[Any], user_id: int, name: str) -> int | None:
    """Return the canonical id the concept `name` (own label or alias) resolves to, or None."""
    return lookup_name(conn, user_id, norm(name))


def require_user(conn: psycopg.Connection[Any], user_id: int) -> None:
    """Raise ValueError when no users row has `user_id`; the test must create the user first."""
    row = conn.execute("SELECT 1 FROM users WHERE id = %s", (user_id,)).fetchone()
    if row is None:
        raise ValueError(
            f"no users row for user {user_id}: insert the user before seeding concepts"
        )


def mark_merged(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int, canonical_id: int
) -> None:
    """Make `concept_id` a merged loser of `canonical_id` for `user_id`, the state a finished merge leaves."""
    conn.execute(
        "INSERT INTO concept_merges (user_id, canonical_id, merged_id, score) VALUES (%s, %s, %s, 1.0) "
        "ON CONFLICT (user_id, merged_id) WHERE undone_at IS NULL DO NOTHING",
        (user_id, canonical_id, concept_id),
    )


def concept_trust(conn: psycopg.Connection[Any], concept_id: int) -> str | None:
    """Return the trust of concept `concept_id`, or None when no concept row has that id."""
    row = conn.execute("SELECT trust FROM concepts WHERE id = %s", (concept_id,)).fetchone()
    return None if row is None else str(row[0])


def count_concepts(conn: psycopg.Connection[Any]) -> int:
    """Return the number of concept rows."""
    row = conn.execute("SELECT count(*) FROM concepts").fetchone()
    assert row is not None
    return int(row[0])


def concept_ids(conn: psycopg.Connection[Any]) -> list[int]:
    """Return the id of every concept row, sorted."""
    rows = conn.execute("SELECT id FROM concepts ORDER BY id").fetchall()
    return [int(row[0]) for row in rows]


def topic_ids(conn: psycopg.Connection[Any]) -> list[int]:
    """Return the id of every topic row, sorted."""
    rows = conn.execute("SELECT id FROM topics ORDER BY id").fetchall()
    return [int(row[0]) for row in rows]


def concept_merged_into(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> int | None:
    """Return the canonical id `concept_id` is actively merged into for `user_id`, or None."""
    row = conn.execute(
        "SELECT canonical_id FROM concept_merges WHERE user_id = %s AND merged_id = %s AND undone_at IS NULL",
        (user_id, concept_id),
    ).fetchone()
    if row is None:
        return None
    return int(row[0])


def concept_names(conn: psycopg.Connection[Any]) -> list[str]:
    """Return the label of every concept row, sorted."""
    rows = conn.execute("SELECT label FROM concepts ORDER BY label").fetchall()
    return [str(row[0]) for row in rows]


def alias_norms(conn: psycopg.Connection[Any]) -> list[str]:
    """Return the normalised form of every alias row, sorted."""
    rows = conn.execute("SELECT alias FROM concept_aliases ORDER BY id").fetchall()
    return sorted(norm(str(row[0])) for row in rows)


def kg_row_counts(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Return the row count of each concept table, to check that a read writes nothing."""
    counts: dict[str, int] = {}
    for table in CONCEPT_TABLES:
        row = conn.execute(f"SELECT count(*) FROM {table}").fetchone()
        assert row is not None
        counts[table] = int(row[0])
    return counts
