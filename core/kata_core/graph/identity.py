"""Graph row identity: merge and undo of a concept, point or topic, concept identity reads and
trust writes for the study side: the one place that names kg_concepts and kg_aliases for study code.

A merge sets `merged_into` on the loser and moves nothing; undo clears it. Every public function
takes `user_id`. The old schema has no per-user concept rows, so `user_id` is not used yet; it is
in the signature so the later schema change does not move the callers.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from typing import Any

import psycopg
from psycopg import sql

from kata_core.graph.concepts import returned_id
from kata_core.graph.normalise import norm
from kata_core.graph.versions import Entity, changed_pair, set_trust_row, write_version
from kata_core.storage.concept_merges import canonical_of as study_canonical_of
from kata_core.storage.concepts import concept_is_ignored, concept_label

# A point is visible to `user_id` when it is shared or owned by that user. Shared by the point reads.
POINT_VISIBLE = "(owner_user_id IS NULL OR owner_user_id = %(user_id)s)"
_SELF_AND_MERGED = "(SELECT k.id FROM kg_concepts k WHERE k.id = {c} OR k.merged_into = {c})"


def member_concepts_sql(ref: str) -> str:
    """Return an SQL subquery of the concept `ref` and the concepts merged straight into it, ids only."""
    return _SELF_AND_MERGED.format(c=ref)


def concept_exists(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> bool:
    """Return True when `concept_id` is a concept row."""
    row = conn.execute("SELECT 1 FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone()
    return row is not None


def concept_name(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str:
    """The stored name of `concept_id`. Raises LookupError when no concept has that id."""
    row = conn.execute("SELECT name FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone()
    if row is None:
        raise LookupError(f"concept {concept_id} does not exist")
    return str(row[0])


def canonical_id(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> int:
    """Follow merged_into from `concept_id` to the canonical row. Raises RuntimeError on a cycle."""
    return canonical_concept_id(conn, concept_id)


def merged_group(conn: psycopg.Connection[Any], user_id: int, canonical: int) -> list[int]:
    """Return `canonical` and every row merged into it, directly or through other merges, in id order."""
    rows = conn.execute(
        "WITH RECURSIVE members(id) AS ("
        " SELECT c.id FROM kg_concepts c WHERE c.id = %s"
        " UNION"
        " SELECT c.id FROM kg_concepts c JOIN members m ON c.merged_into = m.id)"
        " SELECT id FROM members ORDER BY id",
        (canonical,),
    ).fetchall()
    return [int(r[0]) for r in rows]


def live_ids(
    conn: psycopg.Connection[Any], user_id: int, concept_ids: Iterable[int]
) -> dict[int, int]:
    """Map each id to the live row at the end of its merge chain.

    An id with no chain end (a missing row, a dangling merge, or a merge cycle) maps to itself.
    """
    ids = list(concept_ids)
    if not ids:
        return {}
    rows = conn.execute(
        "WITH RECURSIVE chain(start_id, id, merged_into) AS ("
        " SELECT c.id, c.id, c.merged_into FROM kg_concepts c WHERE c.id = ANY(%(ids)s)"
        " UNION"
        " SELECT ch.start_id, c.id, c.merged_into FROM chain ch"
        " JOIN kg_concepts c ON c.id = ch.merged_into)"
        " SELECT start_id, id FROM chain WHERE merged_into IS NULL",
        {"ids": ids},
    ).fetchall()
    live = {concept_id: concept_id for concept_id in ids}
    live.update({int(r[0]): int(r[1]) for r in rows})
    return live


def name_index(
    conn: psycopg.Connection[Any], user_id: int, norm_names: Iterable[str]
) -> dict[str, int]:
    """Map each normalised name that a concept name or alias equals to that concept's canonical id.

    When several concepts match one name, the lowest concept id is used. Names that match nothing
    are absent from the result.
    """
    names = list(norm_names)
    if not names:
        return {}
    rows = conn.execute(
        "SELECT norm, MIN(concept_id) FROM ("
        " SELECT c.norm_name AS norm, c.id AS concept_id FROM kg_concepts c"
        " WHERE c.norm_name = ANY(%(names)s)"
        " UNION SELECT a.norm_alias, a.concept_id FROM kg_aliases a"
        " WHERE a.norm_alias = ANY(%(names)s)) hits GROUP BY norm",
        {"names": names},
    ).fetchall()
    return {str(r[0]): canonical_concept_id(conn, int(r[1])) for r in rows}


def nearest_live(
    conn: psycopg.Connection[Any],
    user_id: int,
    embedder_name: str,
    query: Any,
    exclude_id: int,
    k: int,
) -> list[int]:
    """Up to `k` unmerged concept ids whose stored vector from `embedder_name` is nearest `query`.

    `query` is a vector value; `exclude_id` is never returned. Vectors from other embedders are not
    candidates.
    """
    rows = conn.execute(
        "SELECT v.concept_id FROM kg_concept_vectors v "
        "JOIN kg_concepts c ON c.id = v.concept_id "
        "WHERE v.embedder = %s AND c.merged_into IS NULL AND v.concept_id <> %s "
        "ORDER BY v.embedding <=> %s::vector, v.concept_id LIMIT %s",
        (embedder_name, exclude_id, query, k),
    ).fetchall()
    return [int(row[0]) for row in rows]


def visible_trust(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str | None:
    """Return the trust of `concept_id` when the user sees at least one of its points, else None.

    A point is visible when shared or owned by `user_id`. A concept has no owner column.
    """
    row = conn.execute(
        "SELECT c.trust FROM kg_concepts c WHERE c.id = %s AND EXISTS ("
        "SELECT 1 FROM kg_points p WHERE p.concept_id = c.id "
        "AND (p.owner_user_id IS NULL OR p.owner_user_id = %s))",
        (concept_id, user_id),
    ).fetchone()
    return None if row is None else str(row[0])


def set_trust(conn: psycopg.Connection[Any], user_id: int, concept_id: int, trust: str) -> None:
    """Set the trust of a concept row. Writes an update version row when the trust changed."""
    set_trust_row(conn, "kg_concepts", "concept", concept_id, trust)


def lock_concept(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> None:
    """Lock the concept row until the transaction ends, so concurrent reviews run one after the other."""
    conn.execute("SELECT 1 FROM kg_concepts WHERE id = %s FOR UPDATE", (concept_id,)).fetchone()


def lookup_name(conn: psycopg.Connection[Any], user_id: int, norm: str) -> int | None:
    """Return the canonical concept id whose name or stored alias has comparison form `norm`.

    Returns None when no concept has that form or `norm` is empty. A name matching a concept row
    wins over an alias; the lowest id of each kind is used.
    """
    if not norm:
        return None
    row = conn.execute(
        "SELECT id FROM kg_concepts WHERE norm_name = %s ORDER BY id LIMIT 1", (norm,)
    ).fetchone()
    if row is None:
        row = conn.execute(
            "SELECT concept_id FROM kg_aliases WHERE norm_alias = %s ORDER BY id LIMIT 1", (norm,)
        ).fetchone()
    if row is None:
        return None
    return canonical_id(conn, user_id, int(row[0]))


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
    """Merge concept `merged` into `canonical` and return the merge id. Refusals as in `merge`.

    `user_id` is the actor recorded on the version row; None records no actor (the match apply path,
    as before). The answer fields store NULL when None.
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
    """Undo concept merge `merge_id`; `user_id` is the actor recorded. Idempotent.

    Raises LookupError when no concept merge has `merge_id`.
    """
    undo_merge(conn, "concept", merge_id, user_id)


def list_concept_merges(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int
) -> list[dict[str, Any]]:
    """Return every concept merge that touches `concept_id`, active or undone, newest first."""
    rows = conn.execute(
        "SELECT id, canonical_id, merged_id, quote, model, prompt_version, undone_at "
        "FROM kg_merges WHERE entity = 'concept' AND (canonical_id = %s OR merged_id = %s) "
        "ORDER BY id DESC",
        (concept_id, concept_id),
    ).fetchall()
    return [_merge_row(row) for row in rows]


def get_concept_merge(
    conn: psycopg.Connection[Any], user_id: int, merge_id: int
) -> dict[str, Any] | None:
    """Return the concept merge `merge_id`, or None when no concept merge has that id."""
    row = conn.execute(
        "SELECT id, canonical_id, merged_id, quote, model, prompt_version, undone_at "
        "FROM kg_merges WHERE entity = 'concept' AND id = %s",
        (merge_id,),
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


def live_topic_rows(conn: psycopg.Connection[Any], user_id: int) -> list[tuple[Any, ...]]:
    """Return (id, parent_id, name) of each topic not merged away, by name then id."""
    return list(
        conn.execute(
            "SELECT id, parent_id, name FROM kg_topics WHERE merged_into IS NULL ORDER BY name, id"
        ).fetchall()
    )


def listed_concept_rows(conn: psycopg.Connection[Any], user_id: int) -> list[tuple[Any, ...]]:
    """Return (topic_id, id, name, trust) of each live concept under a topic that has a point this user sees.

    A concept counts through its own points and those of the concepts merged straight into it.
    """
    return list(
        conn.execute(
            "SELECT ct.topic_id, c.id, c.name, c.trust FROM kg_concept_topics ct "
            "JOIN kg_concepts c ON c.id = ct.concept_id "
            "WHERE c.merged_into IS NULL AND EXISTS ("
            "  SELECT 1 FROM kg_points p WHERE p.merged_into IS NULL "
            "  AND p.concept_id IN " + member_concepts_sql("c.id") + " AND " + POINT_VISIBLE + ") "
            "ORDER BY c.name, c.id",
            {"user_id": user_id},
        ).fetchall()
    )


def concept_name_trust(
    conn: psycopg.Connection[Any], user_id: int, canonical: int
) -> tuple[Any, Any] | None:
    """Return (name, trust) of the concept row `canonical`, or None when there is no such row."""
    row = conn.execute("SELECT name, trust FROM kg_concepts WHERE id = %s", (canonical,)).fetchone()
    return None if row is None else (row[0], row[1])


def concept_edge_rows(
    conn: psycopg.Connection[Any], user_id: int, canonical: int
) -> list[tuple[Any, ...]]:
    """Return (direction, kind, concept id, name) of each edge of `canonical` whose other side is visible.

    Direction is 'out' for an edge from the concept and 'in' for one to it. The other side is visible
    only when this user sees one of its points or contexts.
    """
    self_set = member_concepts_sql("%(concept_id)s")
    return list(
        conn.execute(
            "SELECT 'out', e.kind, c.id, c.name FROM kg_edges e "
            "JOIN kg_concepts c ON c.id = e.to_concept_id "
            f"WHERE e.from_concept_id IN {self_set} {_other_side_visible('c.id')} "
            "UNION ALL "
            "SELECT 'in', e.kind, c.id, c.name FROM kg_edges e "
            "JOIN kg_concepts c ON c.id = e.from_concept_id "
            f"WHERE e.to_concept_id IN {self_set} {_other_side_visible('c.id')} "
            "ORDER BY 1, 2, 4, 3",
            {"user_id": user_id, "concept_id": canonical},
        ).fetchall()
    )


def _other_side_visible(other: str) -> str:
    """Return an SQL condition on the edge's other concept column `other`, bound to `%(user_id)s`.

    The other concept passes only when this reader sees one of its points or contexts. A concept
    with no visible row, including a bare concept with no row at all (it has no owner), is not
    listed on an edge.
    """
    own_set = member_concepts_sql(other)
    visible = (
        f"EXISTS (SELECT 1 FROM kg_points p WHERE p.merged_into IS NULL "
        f"AND p.concept_id IN {own_set} AND {POINT_VISIBLE}) "
        f"OR EXISTS (SELECT 1 FROM kg_contexts x WHERE x.concept_id IN {own_set} AND {POINT_VISIBLE})"
    )
    return f"AND ({visible})"


def live_concept_rows(
    conn: psycopg.Connection[Any], user_id: int, concept_ids: Iterable[int]
) -> list[tuple[Any, ...]]:
    """Return (id, name, trust) of each unmerged concept among `concept_ids`, by name then id."""
    ids = list(concept_ids)
    if not ids:
        return []
    return list(
        conn.execute(
            "SELECT c.id, c.name, c.trust FROM kg_concepts c "
            "WHERE c.merged_into IS NULL AND c.id = ANY(%(ids)s) ORDER BY c.name, c.id",
            {"ids": ids},
        ).fetchall()
    )


def remembered_listed_concept_ids(
    conn: psycopg.Connection[Any], user_id: int, study_ids: Iterable[int]
) -> list[int]:
    """Return the canonical concept ids of the study concepts in `study_ids` that the user does not ignore.

    Each study concept is followed to its canonical id and skipped when the user ignores it. Its label,
    normalised, finds the concept of that name. A study concept with no concept adds nothing. Reads
    only: no row is created.
    """
    ids: set[int] = set()
    for remembered_id in study_ids:
        study_id = study_canonical_of(conn, user_id, remembered_id)
        if concept_is_ignored(conn, user_id, study_id):
            continue
        kg_id = find_concept(conn, norm(concept_label(conn, study_id)))
        if kg_id is not None:
            ids.add(canonical_concept_id(conn, kg_id))
    return sorted(ids)


def canonical_concept_id(conn: psycopg.Connection[Any], concept_id: int) -> int:
    """Follow merged_into from `concept_id` to the canonical row. Raises RuntimeError on a cycle."""
    seen = {concept_id}
    current = concept_id
    while True:
        row = conn.execute(
            "SELECT merged_into FROM kg_concepts WHERE id = %s", (current,)
        ).fetchone()
        if row is None or row[0] is None:
            return current
        current = int(row[0])
        if current in seen:
            raise RuntimeError(f"concept merge cycle through concept {current}")
        seen.add(current)


def find_concept(conn: psycopg.Connection[Any], norm_name: str) -> int | None:
    """Return the id of the concept whose norm name or norm alias is `norm_name`, or None. Reads only."""
    row = conn.execute(
        "SELECT c.id FROM kg_concepts c WHERE c.norm_name = %(name)s "
        "UNION SELECT a.concept_id FROM kg_aliases a WHERE a.norm_alias = %(name)s "
        "ORDER BY 1 LIMIT 1",
        {"name": norm_name},
    ).fetchone()
    return None if row is None else int(row[0])


def concept_id_by_norm_name(conn: psycopg.Connection[Any], norm_name: str) -> int | None:
    """Return the lowest id of the concept whose own norm name is `norm_name`, or None. Reads only.

    Aliases do not count here: use find_concept for a name or alias match.
    """
    row = conn.execute(
        "SELECT id FROM kg_concepts WHERE norm_name = %s ORDER BY id LIMIT 1", (norm_name,)
    ).fetchone()
    return None if row is None else int(row[0])


def add_name(
    conn: psycopg.Connection[Any],
    concept_id: int,
    name: str,
    source_id: int | None,
    kind: str,
) -> None:
    """Store `name` as a surface form of `concept_id` in the name table (kg_aliases), once.

    A name whose norm equals the concept's own norm name is not stored. `kind` is 'scan' or 'match'.
    """
    norm_alias = norm(name)
    if not norm_alias:
        return
    row = conn.execute("SELECT norm_name FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone()
    if row is None or row[0] == norm_alias:
        return
    conn.execute(
        "INSERT INTO kg_aliases (concept_id, alias, norm_alias, source_id, kind) "
        "VALUES (%s, %s, %s, %s, %s) ON CONFLICT (concept_id, norm_alias) DO NOTHING",
        (concept_id, name, norm_alias, source_id, kind),
    )


def ensure_topic_path(conn: psycopg.Connection[Any], path: Sequence[str]) -> int:
    """Return the id of the last topic of `path`, a chain of names from area down, creating missing levels."""
    if not path:
        raise ValueError("topic path is empty")
    topic_id = _ensure_topic(conn, None, path[0])
    for name in path[1:]:
        topic_id = _ensure_topic(conn, topic_id, name)
    return topic_id


def _ensure_topic(conn: psycopg.Connection[Any], parent_id: int | None, name: str) -> int:
    norm_name = norm(name)
    if not norm_name:
        raise ValueError(f"topic name {name!r} has nothing to compare")
    row = conn.execute(
        "SELECT id FROM kg_topics WHERE parent_id IS NOT DISTINCT FROM %s AND norm_name = %s",
        (parent_id, norm_name),
    ).fetchone()
    if row is not None:
        return int(row[0])
    topic_id = returned_id(
        conn.execute(
            "INSERT INTO kg_topics (parent_id, name, norm_name) VALUES (%s, %s, %s) RETURNING id",
            (parent_id, name, norm_name),
        ).fetchone()
    )
    write_version(
        conn,
        "topic",
        topic_id,
        "create",
        None,
        {"name": name, "parent_id": parent_id, "norm_name": norm_name},
    )
    return topic_id


def ensure_concept(
    conn: psycopg.Connection[Any],
    name: str,
    topic_id: int,
    model: str,
    prompt_version: str,
    source_id: int | None = None,
    *,
    page_concept_id: int | None = None,
) -> int:
    """Return the canonical concept id for `name`, creating it when no name or alias matches.

    Links the concept to `topic_id`, refreshes model and prompt_version (with an update version
    row) when they changed, and records the scanned surface form in the name table when it
    resolved an existing concept. `page_concept_id` is the id the page carries for the concept; the
    old schema keeps one id per concept, so it is not read here. Raises ValueError when `name` has
    nothing to compare.
    """
    norm_name = norm(name)
    if not norm_name:
        raise ValueError(f"concept name {name!r} has nothing to compare")
    found = find_concept(conn, norm_name)
    if found is None:
        concept_id = _insert_concept(conn, name, norm_name, model, prompt_version)
    else:
        concept_id = canonical_concept_id(conn, found)
        _refresh_model(conn, concept_id, model, prompt_version)
        add_name(conn, concept_id, name, source_id, "scan")
    conn.execute(
        "INSERT INTO kg_concept_topics (concept_id, topic_id) VALUES (%s, %s) "
        "ON CONFLICT (concept_id, topic_id) DO NOTHING",
        (concept_id, topic_id),
    )
    return concept_id


def _insert_concept(
    conn: psycopg.Connection[Any], name: str, norm_name: str, model: str, prompt_version: str
) -> int:
    concept_id = returned_id(
        conn.execute(
            "INSERT INTO kg_concepts (name, norm_name, model, prompt_version) "
            "VALUES (%s, %s, %s, %s) RETURNING id",
            (name, norm_name, model, prompt_version),
        ).fetchone()
    )
    write_version(
        conn,
        "concept",
        concept_id,
        "create",
        None,
        {"name": name, "norm_name": norm_name, "model": model, "prompt_version": prompt_version},
    )
    return concept_id


def _refresh_model(
    conn: psycopg.Connection[Any], concept_id: int, model: str, prompt_version: str
) -> None:
    row = conn.execute(
        "SELECT model, prompt_version FROM kg_concepts WHERE id = %s", (concept_id,)
    ).fetchone()
    if row is None:
        raise RuntimeError(f"concept {concept_id} vanished during upsert")
    old = {"model": row[0], "prompt_version": row[1]}
    before, after = changed_pair(old, {"model": model, "prompt_version": prompt_version})
    if not before:
        return
    conn.execute(
        "UPDATE kg_concepts SET model = %s, prompt_version = %s WHERE id = %s",
        (model, prompt_version, concept_id),
    )
    write_version(conn, "concept", concept_id, "update", before, after)
