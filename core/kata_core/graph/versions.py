"""Version log of graph rows: one kg_versions row per create, update, merge or undo."""

from __future__ import annotations

from typing import Any, Literal

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

Entity = Literal["concept", "point", "topic"]
Op = Literal["create", "update", "merge", "undo"]


def write_version(
    conn: psycopg.Connection[Any],
    entity: Entity,
    entity_id: int,
    op: Op,
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
    *,
    job_id: int | None = None,
    actor_user_id: int | None = None,
) -> None:
    """Append one version row. `before` and `after` are JSON objects, or None for no state."""
    conn.execute(
        "INSERT INTO kg_versions (entity, entity_id, op, before, after, job_id, actor_user_id) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s)",
        (
            entity,
            entity_id,
            op,
            None if before is None else Jsonb(before),
            None if after is None else Jsonb(after),
            job_id,
            actor_user_id,
        ),
    )


def changed_pair(old: dict[str, Any], new: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return (before, after) holding only the keys whose value differs. Both empty when none does."""
    before = {key: old[key] for key in new if old.get(key) != new[key]}
    after = {key: new[key] for key in before}
    return before, after


def set_trust_row(
    conn: psycopg.Connection[Any], table: str, entity: Entity, row_id: int, new_trust: str
) -> None:
    """Set `trust` on row `row_id` of `table` and write an update version row when it changed.

    The caller names a table that has a `trust` column and its entity. Raises RuntimeError when no
    row has `row_id`.
    """
    table_name = sql.Identifier(table)
    row = conn.execute(
        sql.SQL("SELECT trust FROM {} WHERE id = %s").format(table_name), (row_id,)
    ).fetchone()
    if row is None:
        raise RuntimeError(f"{table} row {row_id} vanished during trust update")
    before, after = changed_pair({"trust": row[0]}, {"trust": new_trust})
    if not before:
        return
    conn.execute(
        sql.SQL("UPDATE {} SET trust = %s WHERE id = %s").format(table_name), (new_trust, row_id)
    )
    write_version(conn, entity, row_id, "update", before, after)
