"""Graph merges (D53 shape): a merged concept, point or topic points at a canonical row via merged_into.

A merge moves and deletes nothing: it sets `merged_into` on the loser, inserts one `kg_merges` row and
one `kg_versions` merge row. Undo clears `merged_into`, sets `undone_at` and writes an undo version row.
Refusals raise ValueError before any write. A demoted process step is a concept merged into its process
concept; promoting it undoes that merge, so the step's points keep their ids and concept_id.

`match_apply.apply_answer` is the production caller of merge; the match route is the caller of undo_merge.
Only demote_step and promote_step have no caller. Only canonical_of is read in production, by the graph
reads module.
"""

from __future__ import annotations

from typing import Any

import psycopg
from psycopg import sql

from kata_core.graph.versions import Entity, write_version

_STEP_ENTITY: Entity = "concept"
_TABLES: dict[str, str] = {"concept": "kg_concepts", "point": "kg_points", "topic": "kg_topics"}


def _table(entity: str) -> str:
    try:
        return _TABLES[entity]
    except KeyError:
        raise ValueError(
            f"unknown graph entity {entity!r}; expected concept, point or topic"
        ) from None


def _merged_into(conn: psycopg.Connection[Any], table: str, entity_id: int) -> int | None:
    row = conn.execute(
        sql.SQL("SELECT merged_into FROM {} WHERE id = %s").format(sql.Identifier(table)),
        (entity_id,),
    ).fetchone()
    if row is None:
        raise LookupError(f"{table} row {entity_id} does not exist")
    return None if row[0] is None else int(row[0])


def _set_merged_into(
    conn: psycopg.Connection[Any], table: str, entity_id: int, target: int | None
) -> None:
    conn.execute(
        sql.SQL("UPDATE {} SET merged_into = %s WHERE id = %s").format(sql.Identifier(table)),
        (target, entity_id),
    )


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
    """Merge `merged_id` into `canonical_id` and return the kg_merges id.

    `quote`, `model` and `prompt_version` record the answer that made the merge; None stores NULL.
    Raises ValueError when the ids are equal, the canonical row is itself merged, or the merged row
    already has an active merge. Raises LookupError when a row does not exist. No row changes on error.
    """
    table = _table(entity)
    if canonical_id == merged_id:
        raise ValueError(f"cannot merge {entity} {merged_id} into itself")
    canonical_target = _merged_into(conn, table, canonical_id)
    if canonical_target is not None:
        raise ValueError(
            f"{entity} {canonical_id} is merged into {canonical_target}; merge into its canonical row"
        )
    if _merged_into(conn, table, merged_id) is not None:
        raise ValueError(f"{entity} {merged_id} already has an active merge; undo it first")
    # Two concurrent merges of one loser: the partial unique index kg_merges_active_idx
    # (migration 0033_kata_graph.sql, WHERE undone_at IS NULL) rejects the second INSERT.
    try:
        with conn.transaction():
            row = conn.execute(
                "INSERT INTO kg_merges (entity, canonical_id, merged_id, quote, model, prompt_version) "
                "VALUES (%s, %s, %s, %s, %s, %s) RETURNING id",
                (entity, canonical_id, merged_id, quote, model, prompt_version),
            ).fetchone()
    except psycopg.errors.UniqueViolation as err:
        raise ValueError(
            f"{entity} {merged_id} already has an active merge; undo it first"
        ) from err
    if row is None:
        raise RuntimeError("merge: INSERT ... RETURNING id returned no row")
    _set_merged_into(conn, table, merged_id, canonical_id)
    write_version(
        conn,
        entity,
        merged_id,
        "merge",
        {"merged_into": None},
        {"merged_into": canonical_id},
        actor_user_id=actor_user_id,
    )
    return int(row[0])


def undo_merge(
    conn: psycopg.Connection[Any], entity: Entity, merge_id: int, actor_user_id: int | None
) -> None:
    """Undo merge `merge_id`: clear merged_into, set undone_at, write an undo version row. Idempotent.

    Raises LookupError when no merge of `entity` has `merge_id`.
    """
    table = _table(entity)
    row = conn.execute(
        "SELECT canonical_id, merged_id, undone_at FROM kg_merges WHERE id = %s AND entity = %s",
        (merge_id, entity),
    ).fetchone()
    if row is None:
        raise LookupError(f"merge {merge_id} of {entity} does not exist")
    canonical_id, merged_id, undone_at = int(row[0]), int(row[1]), row[2]
    if undone_at is not None:
        return
    conn.execute("UPDATE kg_merges SET undone_at = now() WHERE id = %s", (merge_id,))
    _set_merged_into(conn, table, merged_id, None)
    write_version(
        conn,
        entity,
        merged_id,
        "undo",
        {"merged_into": canonical_id},
        {"merged_into": None},
        actor_user_id=actor_user_id,
    )


def canonical_of(conn: psycopg.Connection[Any], entity: Entity, entity_id: int) -> int:
    """Follow merged_into from `entity_id` to the canonical row. Raises RuntimeError on a cycle."""
    table = _table(entity)
    seen = {entity_id}
    current = entity_id
    while True:
        target = _merged_into(conn, table, current)
        if target is None:
            return current
        if target in seen:
            raise RuntimeError(f"{entity} merge cycle through {entity} {target}")
        seen.add(target)
        current = target


def demote_step(
    conn: psycopg.Connection[Any],
    step_concept_id: int,
    process_concept_id: int,
    actor_user_id: int | None,
) -> int:
    """Merge a process step concept into its process concept and return the kg_merges id."""
    return merge(conn, _STEP_ENTITY, process_concept_id, step_concept_id, actor_user_id)


def promote_step(
    conn: psycopg.Connection[Any], step_concept_id: int, actor_user_id: int | None
) -> None:
    """Undo the active merge of a demoted step concept. Raises LookupError when it has none."""
    row = conn.execute(
        "SELECT id FROM kg_merges WHERE entity = %s AND merged_id = %s AND undone_at IS NULL",
        (_STEP_ENTITY, step_concept_id),
    ).fetchone()
    if row is None:
        raise LookupError(f"concept {step_concept_id} has no active merge to promote")
    undo_merge(conn, _STEP_ENTITY, int(row[0]), actor_user_id)
