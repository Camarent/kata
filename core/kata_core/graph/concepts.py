"""Graph sources, topics, concepts, aliases and edges: upserts with stable ids.

Identity: a topic is (parent, norm name); a concept is its norm name or a norm alias hit, followed
through merged_into to the canonical row. Rescans only add or update: nothing is deleted.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import psycopg

from kata_core.graph.normalise import norm
from kata_core.graph.versions import changed_pair, write_version


def _returned_id(row: tuple[Any, ...] | None) -> int:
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
    return _returned_id(row)


def _upsert_topic(conn: psycopg.Connection[Any], parent_id: int | None, name: str) -> int:
    norm_name = norm(name)
    if not norm_name:
        raise ValueError(f"topic name {name!r} has nothing to compare")
    row = conn.execute(
        "SELECT id FROM kg_topics WHERE parent_id IS NOT DISTINCT FROM %s AND norm_name = %s",
        (parent_id, norm_name),
    ).fetchone()
    if row is not None:
        return int(row[0])
    topic_id = _returned_id(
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


def upsert_topic_path(conn: psycopg.Connection[Any], path: Sequence[str]) -> int:
    """Return the id of the last topic of `path`, a chain of names from area down, creating missing levels."""
    if not path:
        raise ValueError("topic path is empty")
    topic_id = _upsert_topic(conn, None, path[0])
    for name in path[1:]:
        topic_id = _upsert_topic(conn, topic_id, name)
    return topic_id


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


def _insert_concept(
    conn: psycopg.Connection[Any], name: str, norm_name: str, model: str, prompt_version: str
) -> int:
    concept_id = _returned_id(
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


def concept_name(conn: psycopg.Connection[Any], concept_id: int) -> str:
    """The stored name of `concept_id`. Raises LookupError when no concept has that id."""
    row = conn.execute("SELECT name FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone()
    if row is None:
        raise LookupError(f"concept {concept_id} does not exist")
    return str(row[0])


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


def upsert_concept(
    conn: psycopg.Connection[Any],
    name: str,
    topic_id: int,
    model: str,
    prompt_version: str,
    source_id: int | None = None,
) -> int:
    """Return the canonical concept id for `name`, creating it when no name or alias matches.

    Links the concept to `topic_id`, refreshes model and prompt_version (with an update version
    row) when they changed, and records the scanned surface form in the name table when it
    resolved an existing concept. Raises ValueError when `name` has nothing to compare.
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
    return _returned_id(row)
