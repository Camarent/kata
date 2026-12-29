"""Automatic concept merges (D53): a merged concept points at a canonical concept, per user.

A merge moves no marks: `canonical_of` and `effective_state` read through it. Undo sets `undone_at`,
keeps the row and records the pair as rejected, so the scan never proposes it again. Every read and
write takes the acting user_id; a merge belongs to the user who recorded it.
"""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.storage.concepts import concept_topic_id, concept_visible


def _is_canonical_of_active_merge(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int
) -> bool:
    row = conn.execute(
        "SELECT 1 FROM concept_merges WHERE user_id = %s AND canonical_id = %s AND undone_at IS NULL",
        (user_id, concept_id),
    ).fetchone()
    return row is not None


def _is_merged_in_active_merge(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int
) -> bool:
    row = conn.execute(
        "SELECT 1 FROM concept_merges WHERE user_id = %s AND merged_id = %s AND undone_at IS NULL",
        (user_id, concept_id),
    ).fetchone()
    return row is not None


def is_rejected(conn: psycopg.Connection[Any], user_id: int, a: int, b: int) -> bool:
    """True when `user_id` undid a merge of the pair (`a`, `b`), in either order."""
    low_id, high_id = min(a, b), max(a, b)
    row = conn.execute(
        "SELECT 1 FROM concept_merge_rejected WHERE user_id = %s AND low_id = %s AND high_id = %s",
        (user_id, low_id, high_id),
    ).fetchone()
    return row is not None


def record_merge(
    conn: psycopg.Connection[Any],
    user_id: int,
    canonical_id: int,
    merged_id: int,
    score: float,
    *,
    quote: str | None = None,
    model: str | None = None,
    prompt_version: str | None = None,
) -> int:
    """Merge `merged_id` into `canonical_id` for `user_id` and return the merge id.

    `quote`, `model` and `prompt_version` record the answer that made the merge; None stores NULL.
    Raises LookupError when either concept is not visible to the user. Raises ValueError when the
    ids are equal, the concepts sit in different topics, the pair was undone before, the merged
    concept is already canonical of an active merge, or the canonical concept is itself merged
    (no chains).
    """
    if canonical_id == merged_id:
        raise ValueError(f"cannot merge concept {merged_id} into itself")
    for concept_id in (canonical_id, merged_id):
        if not concept_visible(conn, user_id, concept_id):
            raise LookupError(f"concept {concept_id} is not visible to user {user_id}")
    if concept_topic_id(conn, canonical_id) != concept_topic_id(conn, merged_id):
        raise ValueError(f"concepts {canonical_id} and {merged_id} are in different topics")
    if is_rejected(conn, user_id, canonical_id, merged_id):
        raise ValueError(f"merge of {merged_id} into {canonical_id} was undone and is rejected")
    if _is_canonical_of_active_merge(conn, user_id, merged_id):
        raise ValueError(
            f"concept {merged_id} is canonical of an active merge; merges do not chain"
        )
    if _is_merged_in_active_merge(conn, user_id, canonical_id):
        raise ValueError(f"concept {canonical_id} is merged; merges do not chain")
    try:
        with conn.transaction():
            row = conn.execute(
                "INSERT INTO concept_merges (user_id, canonical_id, merged_id, score, quote, model, prompt_version) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id",
                (user_id, canonical_id, merged_id, score, quote, model, prompt_version),
            ).fetchone()
    except psycopg.errors.UniqueViolation as err:
        # Two concurrent merges of one loser: the partial unique index
        # concept_merges_active_merged (migration 0031) rejects the second INSERT.
        raise ValueError(f"concept {merged_id} already has an active merge; undo it first") from err
    if row is None:
        raise RuntimeError("record_merge: INSERT ... RETURNING id returned no row")
    return int(row[0])


def undo_merge(conn: psycopg.Connection[Any], user_id: int, merge_id: int) -> None:
    """Undo merge `merge_id` of `user_id`: set undone_at and reject the pair. Idempotent.

    Raises LookupError when the merge does not exist or belongs to another user.
    """
    row = conn.execute(
        "SELECT canonical_id, merged_id FROM concept_merges WHERE id = %s AND user_id = %s",
        (merge_id, user_id),
    ).fetchone()
    if row is None:
        raise LookupError(f"merge {merge_id} does not exist for user {user_id}")
    canonical_id, merged_id = int(row[0]), int(row[1])
    conn.execute(
        "UPDATE concept_merges SET undone_at = now() WHERE id = %s AND undone_at IS NULL",
        (merge_id,),
    )
    low_id, high_id = min(canonical_id, merged_id), max(canonical_id, merged_id)
    conn.execute(
        "INSERT INTO concept_merge_rejected (user_id, low_id, high_id) VALUES (%s, %s, %s) "
        "ON CONFLICT (user_id, low_id, high_id) DO NOTHING",
        (user_id, low_id, high_id),
    )


def canonical_of(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> int:
    """Return the canonical concept of `concept_id` for `user_id`: its active merge target, or itself."""
    row = conn.execute(
        "SELECT canonical_id FROM concept_merges WHERE user_id = %s AND merged_id = %s AND undone_at IS NULL",
        (user_id, concept_id),
    ).fetchone()
    return concept_id if row is None else int(row[0])


def active_merges_of(
    conn: psycopg.Connection[Any], user_id: int, canonical_id: int
) -> list[tuple[int, str]]:
    """Return (merge id, merged label) for each active merge into `canonical_id`, ordered by merge id."""
    rows = conn.execute(
        "SELECT m.id, c.label FROM concept_merges m JOIN concepts c ON c.id = m.merged_id "
        "WHERE m.user_id = %s AND m.canonical_id = %s AND m.undone_at IS NULL ORDER BY m.id",
        (user_id, canonical_id),
    ).fetchall()
    return [(int(merge_id), str(label)) for merge_id, label in rows]


def effective_state(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str | None:
    """Return the state `user_id` sees for `concept_id` through merges.

    The mark of the canonical concept wins. Without one, the mark of `concept_id` itself counts
    when it is merged. None when neither has a mark.
    """
    canonical_id = canonical_of(conn, user_id, concept_id)
    candidates = [canonical_id] if canonical_id == concept_id else [canonical_id, concept_id]
    for mark_concept_id in candidates:
        row = conn.execute(
            "SELECT state FROM concept_marks WHERE user_id = %s AND concept_id = %s",
            (user_id, mark_concept_id),
        ).fetchone()
        if row is not None:
            return str(row[0])
    return None
