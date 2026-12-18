"""Graph contexts and mentions: background text on a concept or topic, and names a page only mentions.

A context is identified by (target, source, owner, norm text). A mention is identified by
(source, norm name) and never becomes a concept. Rescans only add: nothing is deleted.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import psycopg

from kata_core.graph.normalise import norm
from kata_core.graph.points import owner_user_id_for


def _find_context(
    conn: psycopg.Connection[Any],
    source_id: int,
    owner_user_id: int | None,
    concept_id: int | None,
    topic_id: int | None,
    norm_text: str,
) -> int | None:
    rows = conn.execute(
        "SELECT id, text FROM kg_contexts "
        "WHERE source_id = %s AND owner_user_id IS NOT DISTINCT FROM %s "
        "AND concept_id IS NOT DISTINCT FROM %s AND topic_id IS NOT DISTINCT FROM %s ORDER BY id",
        (source_id, owner_user_id, concept_id, topic_id),
    ).fetchall()
    for context_id, text in rows:
        if norm(text) == norm_text:
            return int(context_id)
    return None


def upsert_context(
    conn: psycopg.Connection[Any],
    user_id: int,
    row: Mapping[str, Any],
    concept_id: int | None,
    topic_id: int | None,
    source_id: int,
) -> int:
    """Return the id of the context `row` on `concept_id`, or on `topic_id` when no concept is given.

    `row` is one parsed CONTEXT: text and scope. The owner comes from `owner_user_id_for`. Raises
    ValueError when no target is given or the text has nothing to compare.
    """
    text = row["text"]
    norm_text = norm(text)
    if not norm_text:
        raise ValueError(f"context text {text!r} has nothing to compare")
    if concept_id is None and topic_id is None:
        raise ValueError("context needs a concept or a topic")
    target_concept = concept_id
    target_topic = None if concept_id is not None else topic_id
    owner_user_id = owner_user_id_for(row, user_id)
    found = _find_context(conn, source_id, owner_user_id, target_concept, target_topic, norm_text)
    if found is not None:
        return found
    inserted = conn.execute(
        "INSERT INTO kg_contexts (concept_id, topic_id, source_id, text, owner_user_id) "
        "VALUES (%s, %s, %s, %s, %s) RETURNING id",
        (target_concept, target_topic, source_id, text, owner_user_id),
    ).fetchone()
    if inserted is None:
        raise RuntimeError("graph upsert: INSERT ... RETURNING id returned no row")
    return int(inserted[0])


def upsert_mention(
    conn: psycopg.Connection[Any], source_id: int, name: str, concept_id: int | None = None
) -> int:
    """Return the id of the mention `name` on `source_id`, creating it once.

    A mention is a name only referred to in passing. It is stored with `concept_id` (None by
    default) and never creates a row in kg_concepts. Raises ValueError when `name` has nothing
    to compare.
    """
    norm_name = norm(name)
    if not norm_name:
        raise ValueError(f"mention name {name!r} has nothing to compare")
    row = conn.execute(
        "SELECT id FROM kg_mentions WHERE source_id = %s AND norm_name = %s ORDER BY id LIMIT 1",
        (source_id, norm_name),
    ).fetchone()
    if row is not None:
        return int(row[0])
    inserted = conn.execute(
        "INSERT INTO kg_mentions (source_id, name, norm_name, concept_id) "
        "VALUES (%s, %s, %s, %s) RETURNING id",
        (source_id, name, norm_name, concept_id),
    ).fetchone()
    if inserted is None:
        raise RuntimeError("graph upsert: INSERT ... RETURNING id returned no row")
    return int(inserted[0])
