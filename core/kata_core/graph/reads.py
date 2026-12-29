"""Graph reads: topic tree, concept detail and page view, each limited to what one user may see.

A point or context is visible when it is public (owner_user_id NULL) or owned by the reading user.
Concepts, topics, sources and mentions carry no owner, so their names are shown to every reader;
only the points and contexts under them are filtered. Merged topics, concepts and points are not
listed. A merged concept id resolves to its canonical row. Each function returns plain dicts.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

import psycopg

from kata_core.graph.identity import (
    _MERGED_AWAY,
    CONCEPT_VISIBLE,
    POINT_VISIBLE,
    canonical_id,
    concept_exists,
    concept_name_trust,
    member_concepts_sql,
    remembered_listed_concept_ids,
)
from kata_core.storage.scan_blocks import page_block_words

_CORE_FIRST = "CASE priority WHEN 'core' THEN 0 ELSE 1 END, id"
_POINT_COLUMNS = "id, question, answer, quote, priority, qtype, claim_source, trust, owner_user_id"


def _rows(
    conn: psycopg.Connection[Any], query: str, params: dict[str, Any]
) -> list[tuple[Any, ...]]:
    return list(conn.execute(query, params).fetchall())


def _point(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "id": int(row[0]),
        "question": row[1],
        "answer": row[2],
        "quote": row[3],
        "priority": row[4],
        "qtype": row[5],
        "claim_source": row[6],
        "trust": row[7],
        "private": row[8] is not None,
    }


def topic_tree(conn: psycopg.Connection[Any], user_id: int) -> list[dict[str, Any]]:
    """Return the topics as a nested tree of roots, each with children and the concepts it lists.

    A concept is listed under a topic only when it has at least one point this user may see.
    """
    topics = live_topic_rows(conn, user_id)
    concepts_by_topic: dict[int, list[dict[str, Any]]] = {}
    for topic_id, concept_id, name, trust in listed_concept_rows(conn, user_id):
        concepts_by_topic.setdefault(int(topic_id), []).append(
            {"id": int(concept_id), "name": name, "trust": trust}
        )
    return _nest(topics, concepts_by_topic)


def _nest(
    topics: list[tuple[Any, ...]], concepts_by_topic: dict[int, list[dict[str, Any]]]
) -> list[dict[str, Any]]:
    nodes: dict[int, dict[str, Any]] = {
        int(topic_id): {
            "id": int(topic_id),
            "name": name,
            "concepts": concepts_by_topic.get(int(topic_id), []),
            "children": [],
        }
        for topic_id, _parent, name in topics
    }
    roots: list[dict[str, Any]] = []
    for topic_id, parent_id, _name in topics:
        node = nodes[int(topic_id)]
        if parent_id is not None and int(parent_id) in nodes:
            nodes[int(parent_id)]["children"].append(node)
        else:
            roots.append(node)
    return roots


def concept_detail(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int
) -> dict[str, Any] | None:
    """Return the canonical concept for `concept_id` with its visible points, contexts and edges.

    Points come core first, then detail, each by id. Edges list both directions with the other
    concept's name. Returns None when no concept has `concept_id`, or when the concept has points or
    contexts and this reader sees none of them.
    """
    if not concept_exists(conn, user_id, concept_id):
        return None
    canonical = canonical_id(conn, user_id, concept_id)
    params = {"user_id": user_id, "concept_id": canonical}
    self_set = member_concepts_sql("%(concept_id)s")
    name, trust = concept_name_trust(conn, user_id, canonical) or (None, None)
    points = _rows(
        conn,
        f"SELECT {_POINT_COLUMNS} FROM kg_points WHERE merged_into IS NULL "
        f"AND concept_id IN {self_set} AND {POINT_VISIBLE} ORDER BY {_CORE_FIRST}",
        params,
    )
    contexts = _rows(
        conn,
        f"SELECT id, text FROM kg_contexts WHERE concept_id IN {self_set} AND {POINT_VISIBLE} "
        "ORDER BY id",
        params,
    )
    if not points and not contexts and _has_hidden_rows(conn, self_set, params):
        return None
    edges = concept_edge_rows(conn, user_id, canonical)
    return {
        "id": canonical,
        "name": name,
        "trust": trust,
        "points": [_point(row) for row in points],
        "contexts": [{"id": int(row[0]), "text": row[1]} for row in contexts],
        "edges": [
            {"direction": row[0], "kind": row[1], "concept_id": int(row[2]), "name": row[3]}
            for row in edges
        ],
    }


def _has_hidden_rows(conn: psycopg.Connection[Any], self_set: str, params: dict[str, Any]) -> bool:
    """Return True when the concept has a live point or any context that this reader may not see."""
    row = conn.execute(
        f"SELECT EXISTS (SELECT 1 FROM kg_points WHERE merged_into IS NULL "
        f"AND concept_id IN {self_set}) OR EXISTS (SELECT 1 FROM kg_contexts "
        f"WHERE concept_id IN {self_set})",
        params,
    ).fetchone()
    return bool(row and row[0])


def _remembered_kg_concept_ids(
    conn: psycopg.Connection[Any], user_id: int, page_key: str
) -> list[int]:
    """Return the canonical kg concept ids of the study concepts this user remembers on `page_key`.

    The remembered study concepts of the page are mapped to listed concepts by
    `remembered_listed_concept_ids`. Reads only: no row is created.
    """
    study_ids = [
        study_id
        for stored in page_block_words(conn, user_id, page_key).values()
        for study_id in stored
    ]
    return remembered_listed_concept_ids(conn, user_id, study_ids)


def page_view(conn: psycopg.Connection[Any], user_id: int, page_key: str) -> dict[str, Any]:
    """Return what one page holds: its concepts, visible points and contexts, and this user's mentions.

    Concepts are those of the page's points, contexts and this user's mentions, plus the kg concepts
    this user remembers on the page (see `_remembered_kg_concept_ids`). Points and contexts come from
    every source of `page_key`, filtered to what `user_id` may see. Mentions come only from this
    user's own source of the page. A mention's concept is null when it was not resolved to a concept.
    """
    remembered = _remembered_kg_concept_ids(conn, user_id, page_key)
    page_points = (
        "SELECT p.id FROM kg_points p "
        "JOIN kg_point_sources ps ON ps.point_id = p.id "
        "JOIN kg_sources s ON s.id = ps.source_id WHERE s.page_key = %(page_key)s"
    )
    page_contexts = (
        "SELECT x.id FROM kg_contexts x JOIN kg_sources s ON s.id = x.source_id "
        "WHERE s.page_key = %(page_key)s"
    )
    params = {"user_id": user_id, "page_key": page_key}
    points = _rows(
        conn,
        f"SELECT {_POINT_COLUMNS} FROM kg_points WHERE merged_into IS NULL "
        f"AND id IN ({page_points}) AND {POINT_VISIBLE} ORDER BY {_CORE_FIRST}",
        params,
    )
    contexts = _rows(
        conn,
        "SELECT x.id, x.text, x.concept_id, x.topic_id FROM kg_contexts x "
        f"WHERE x.id IN ({page_contexts}) AND {POINT_VISIBLE} "
        "ORDER BY x.id",
        params,
    )
    mentions = _rows(
        conn,
        "SELECT m.id, m.name, m.concept_id FROM kg_mentions m "
        "JOIN kg_sources s ON s.id = m.source_id "
        "WHERE s.page_key = %(page_key)s AND s.user_id = %(user_id)s ORDER BY m.id",
        params,
    )
    concept_ids = _rows(
        conn,
        f"SELECT concept_id FROM kg_points WHERE id IN ({page_points}) AND {POINT_VISIBLE} "
        f"UNION SELECT concept_id FROM kg_contexts WHERE id IN ({page_contexts}) AND {POINT_VISIBLE} "
        "UNION SELECT m.concept_id FROM kg_mentions m JOIN kg_sources s ON s.id = m.source_id "
        "WHERE s.page_key = %(page_key)s AND s.user_id = %(user_id)s "
        "UNION SELECT unnest(%(remembered)s::bigint[])",
        {**params, "remembered": remembered},
    )
    concepts = live_concept_rows(
        conn, user_id, [int(row[0]) for row in concept_ids if row[0] is not None]
    )
    return {
        "page_key": page_key,
        "concepts": [{"id": int(r[0]), "name": r[1], "trust": r[2]} for r in concepts],
        "points": [_point(row) for row in points],
        "contexts": [
            {
                "id": int(r[0]),
                "text": r[1],
                "concept_id": _optional_int(r[2]),
                "topic_id": _optional_int(r[3]),
            }
            for r in contexts
        ],
        "mentions": [
            {"id": int(r[0]), "name": r[1], "concept_id": _optional_int(r[2])} for r in mentions
        ],
    }


def _optional_int(value: Any) -> int | None:
    return None if value is None else int(value)


def live_topic_rows(conn: psycopg.Connection[Any], user_id: int) -> list[tuple[Any, ...]]:
    """Return (id, parent_id, name) of the topic tree, by name then id.

    Category nodes sit over topic nodes: a category node has id minus the category id and no
    parent; a topic node's parent is minus its category id.
    """
    return list(
        conn.execute(
            "SELECT id, parent_id, name FROM ("
            " SELECT -c.id AS id, NULL::bigint AS parent_id, c.name AS name FROM categories c"
            " UNION ALL"
            " SELECT t.id, -t.category_id, t.label FROM topics t"
            " WHERE t.owner_user_id IS NULL OR t.owner_user_id = %s"
            ") n ORDER BY name, id",
            (user_id,),
        ).fetchall()
    )


def listed_concept_rows(conn: psycopg.Connection[Any], user_id: int) -> list[tuple[Any, ...]]:
    """Return (topic_id, id, label, trust) of each live concept that has a point this user sees.

    A concept counts through its own points and those of the concepts merged straight into it.
    """
    return list(
        conn.execute(
            "SELECT c.topic_id, c.id, c.label, c.trust FROM concepts c "
            f"WHERE NOT {_MERGED_AWAY.format(c='c.id')} AND {CONCEPT_VISIBLE} AND EXISTS ("
            "  SELECT 1 FROM kg_points p WHERE p.concept_id IN "
            + member_concepts_sql("c.id")
            + " AND "
            + POINT_VISIBLE
            + ") "
            "ORDER BY c.label, c.id",
            {"user_id": user_id},
        ).fetchall()
    )


def concept_edge_rows(
    conn: psycopg.Connection[Any], user_id: int, canonical: int
) -> list[tuple[Any, ...]]:
    """Return (direction, kind, concept id, label) of each edge of `canonical` whose other side is visible.

    Direction is 'out' for an edge from the concept and 'in' for one to it. The other side is visible
    only when this user sees one of its points or contexts.
    """
    self_set = member_concepts_sql("%(concept_id)s")
    return list(
        conn.execute(
            "SELECT 'out', e.kind, c.id, c.label FROM kg_edges e "
            "JOIN concepts c ON c.id = e.to_concept_id "
            f"WHERE e.from_concept_id IN {self_set} {_other_side_visible('c.id')} "
            "UNION ALL "
            "SELECT 'in', e.kind, c.id, c.label FROM kg_edges e "
            "JOIN concepts c ON c.id = e.from_concept_id "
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
        f"EXISTS (SELECT 1 FROM kg_points p WHERE p.concept_id IN {own_set} AND {POINT_VISIBLE}) "
        f"OR EXISTS (SELECT 1 FROM kg_contexts x WHERE x.concept_id IN {own_set} AND {POINT_VISIBLE})"
    )
    return f"AND ({visible})"


def live_concept_rows(
    conn: psycopg.Connection[Any], user_id: int, concept_ids: Iterable[int]
) -> list[tuple[Any, ...]]:
    """Return (id, label, trust) of each live concept among `concept_ids`, by label then id."""
    ids = list(concept_ids)
    if not ids:
        return []
    return list(
        conn.execute(
            "SELECT c.id, c.label, c.trust FROM concepts c "
            f"WHERE NOT {_MERGED_AWAY.format(c='c.id')} AND c.id = ANY(%(ids)s) "
            "ORDER BY c.label, c.id",
            {"user_id": user_id, "ids": ids},
        ).fetchall()
    )
