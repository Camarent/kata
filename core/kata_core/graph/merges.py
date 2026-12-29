"""Concept merges on the graph: record, undo and read them per user, over concept_merges.

Merge and undo take the acting user and write a version row on the merged concept; the list and
get reads only. The storage rows live in storage/concept_merges.py; this module adds the version rows.
"""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.graph.versions import Entity, write_version
from kata_core.storage.concept_merges import (
    record_merge as study_record_merge,
)
from kata_core.storage.concept_merges import (
    undo_merge as study_undo_merge,
)


# Score recorded for an explicit merge: the full score.
MERGE_SCORE_FULL = 1.0

def merge(
    conn: psycopg.Connection[Any],
    entity: Entity,
    canonical_id: int,
    merged_id: int,
    actor_user_id: int | None,
    *,
    quote: str | None = None,
    model: str | None = None,
    prompt_version: str | None = None,
) -> int:
    """Merge concept `merged_id` into `canonical_id` for `actor_user_id` and return the merge id.

    The merge is recorded through record_merge per user, which stores `quote`, `model` and
    `prompt_version`. Raises ValueError when the ids are equal, the concepts are not visible to
    the actor, or a merge rule refuses; LookupError when a concept is not visible. No row changes
    on error.
    """
    if entity != "concept":
        raise ValueError(f"unknown graph entity {entity!r}; only per-user concept merges remain")
    if actor_user_id is None:
        raise ValueError(
            "a concept merge needs the user it is recorded for; actor_user_id is required"
        )
    merge_id = study_record_merge(
        conn,
        actor_user_id,
        canonical_id,
        merged_id,
        MERGE_SCORE_FULL,
        quote=quote,
        model=model,
        prompt_version=prompt_version,
    )
    write_version(
        conn,
        "concept",
        merged_id,
        "merge",
        None,
        {"canonical_id": canonical_id},
        actor_user_id=actor_user_id,
    )
    return merge_id


def undo_merge(
    conn: psycopg.Connection[Any], entity: Entity, merge_id: int, actor_user_id: int | None
) -> None:
    """Undo merge `merge_id` of `actor_user_id`: set undone_at and reject the pair. Idempotent.

    Raises LookupError when no merge of `entity` has `merge_id` for that user.
    """
    if entity != "concept":
        raise ValueError(f"unknown graph entity {entity!r}; only per-user concept merges remain")
    if actor_user_id is None:
        raise ValueError("undoing a concept merge needs the user it belongs to")
    record = get_concept_merge(conn, actor_user_id, merge_id)
    if record is None:
        raise LookupError(f"merge {merge_id} of {entity} does not exist")
    if record["undone"]:
        return
    study_undo_merge(conn, actor_user_id, merge_id)
    write_version(
        conn, "concept", record["merged_id"], "undo", None, None, actor_user_id=actor_user_id
    )


def merge_concepts(
    conn: psycopg.Connection[Any],
    user_id: int | None,
    canonical: int,
    merged: int,
    *,
    quote: str | None = None,
    model: str | None = None,
    prompt_version: str | None = None,
) -> int:
    """Merge concept `merged` into `canonical` for `user_id` and return the merge id. Refusals as in `merge`.

    `user_id` is the user the merge is recorded for and the actor on the version row. The answer
    fields store NULL when None.
    """
    return merge(
        conn,
        "concept",
        canonical,
        merged,
        user_id,
        quote=quote,
        model=model,
        prompt_version=prompt_version,
    )


def undo_concept_merge(conn: psycopg.Connection[Any], user_id: int, merge_id: int) -> None:
    """Undo concept merge `merge_id` of `user_id`. Idempotent.

    Raises LookupError when no concept merge of that user has `merge_id`.
    """
    undo_merge(conn, "concept", merge_id, user_id)


def list_concept_merges(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int
) -> list[dict[str, Any]]:
    """Return every concept merge of `user_id` that touches `concept_id`, active or undone, newest first."""
    rows = conn.execute(
        "SELECT id, canonical_id, merged_id, quote, model, prompt_version, undone_at "
        "FROM concept_merges WHERE user_id = %s AND (canonical_id = %s OR merged_id = %s) "
        "ORDER BY id DESC",
        (user_id, concept_id, concept_id),
    ).fetchall()
    return [_merge_row(row) for row in rows]


def get_concept_merge(
    conn: psycopg.Connection[Any], user_id: int, merge_id: int
) -> dict[str, Any] | None:
    """Return the concept merge `merge_id` of `user_id`, or None when that user has no such merge."""
    row = conn.execute(
        "SELECT id, canonical_id, merged_id, quote, model, prompt_version, undone_at "
        "FROM concept_merges WHERE user_id = %s AND id = %s",
        (user_id, merge_id),
    ).fetchone()
    return None if row is None else _merge_row(row)


def _merge_row(row: tuple[Any, ...]) -> dict[str, Any]:
    merge_id, canonical_id_, merged_id, quote, model, prompt_version, undone_at = row
    return {
        "id": int(merge_id),
        "canonical_id": int(canonical_id_),
        "merged_id": int(merged_id),
        "quote": quote,
        "model": model,
        "prompt_version": prompt_version,
        "undone": undone_at is not None,
    }
