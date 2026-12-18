"""Version log of graph rows: one kg_versions row per create, update, merge or undo."""

from __future__ import annotations

from typing import Any, Literal

import psycopg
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
