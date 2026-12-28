"""Graph reads: topic tree, concept detail and page view, each limited to what one user may see.

A point or context is visible when it is public (owner_user_id NULL) or owned by the reading user.
Concepts, topics, sources and mentions carry no owner, so their names are shown to every reader;
only the points and contexts under them are filtered. Merged topics, concepts and points are not
listed. A merged concept id resolves to its canonical row. Each function returns plain dicts.
"""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.graph.concepts import canonical_concept_id, find_concept
from kata_core.graph.merges import canonical_of
from kata_core.graph.normalise import norm
from kata_core.storage.concept_merges import canonical_of as study_canonical_of
from kata_core.storage.concepts import concept_is_ignored, concept_label
from kata_core.storage.scan_blocks import page_block_words

_VISIBLE = "(owner_user_id IS NULL OR owner_user_id = %(user_id)s)"
_CORE_FIRST = "CASE priority WHEN 'core' THEN 0 ELSE 1 END, id"
# The concept itself and the concepts merged straight into it: their points and contexts belong to it.
_SELF_AND_MERGED = "(SELECT k.id FROM kg_concepts k WHERE k.id = {c} OR k.merged_into = {c})"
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
    topics = _rows(
        conn,
        "SELECT id, parent_id, name FROM kg_topics WHERE merged_into IS NULL ORDER BY name, id",
        {},
    )
    concept_rows = _rows(
        conn,
        "SELECT ct.topic_id, c.id, c.name, c.trust FROM kg_concept_topics ct "
        "JOIN kg_concepts c ON c.id = ct.concept_id "
        "WHERE c.merged_into IS NULL AND EXISTS ("
        "  SELECT 1 FROM kg_points p WHERE p.merged_into IS NULL "
        "  AND p.concept_id IN " + _SELF_AND_MERGED.format(c="c.id") + " AND " + _VISIBLE + ") "
        "ORDER BY c.name, c.id",
        {"user_id": user_id},
    )
    concepts_by_topic: dict[int, list[dict[str, Any]]] = {}
    for topic_id, concept_id, name, trust in concept_rows:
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
    if conn.execute("SELECT 1 FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone() is None:
        return None
    canonical_id = canonical_of(conn, "concept", concept_id)
    params = {"user_id": user_id, "concept_id": canonical_id}
    self_set = _SELF_AND_MERGED.format(c="%(concept_id)s")
    name, trust = conn.execute(
        "SELECT name, trust FROM kg_concepts WHERE id = %s", (canonical_id,)
    ).fetchone() or (None, None)
    points = _rows(
        conn,
        f"SELECT {_POINT_COLUMNS} FROM kg_points WHERE merged_into IS NULL "
        f"AND concept_id IN {self_set} AND {_VISIBLE} ORDER BY {_CORE_FIRST}",
        params,
    )
    contexts = _rows(
        conn,
        f"SELECT id, text FROM kg_contexts WHERE concept_id IN {self_set} AND {_VISIBLE} ORDER BY id",
        params,
    )
    if not points and not contexts and _has_hidden_rows(conn, self_set, params):
        return None
    edges = _rows(
        conn,
        "SELECT 'out', e.kind, c.id, c.name FROM kg_edges e "
        "JOIN kg_concepts c ON c.id = e.to_concept_id "
        f"WHERE e.from_concept_id IN {self_set} {_other_side_visible('c.id')} "
        "UNION ALL "
        "SELECT 'in', e.kind, c.id, c.name FROM kg_edges e "
        "JOIN kg_concepts c ON c.id = e.from_concept_id "
        f"WHERE e.to_concept_id IN {self_set} {_other_side_visible('c.id')} "
        "ORDER BY 1, 2, 4, 3",
        params,
    )
    return {
        "id": canonical_id,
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


def _other_side_visible(other: str) -> str:
    """Return an SQL condition on the edge's other concept column `other`, bound to `%(user_id)s`.

    The other concept passes only when this reader sees one of its points or contexts. A concept
    with no visible row, including a bare concept with no row at all (it has no owner), is not
    listed on an edge.
    """
    own_set = _SELF_AND_MERGED.format(c=other)
    visible = (
        f"EXISTS (SELECT 1 FROM kg_points p WHERE p.merged_into IS NULL "
        f"AND p.concept_id IN {own_set} AND {_VISIBLE}) "
        f"OR EXISTS (SELECT 1 FROM kg_contexts x WHERE x.concept_id IN {own_set} AND {_VISIBLE})"
    )
    return f"AND ({visible})"


def _remembered_kg_concept_ids(
    conn: psycopg.Connection[Any], user_id: int, page_key: str
) -> list[int]:
    """Return the canonical kg concept ids of the study concepts this user remembers on `page_key`.

    Each remembered study concept is followed to its canonical id and skipped when the user ignores
    it. Its label, normalised, finds the kg concept of that name. A study concept with no kg concept
    adds nothing. Reads only: no row is created.
    """
    ids: set[int] = set()
    for stored in page_block_words(conn, user_id, page_key).values():
        for remembered_id in stored:
            study_id = study_canonical_of(conn, user_id, remembered_id)
            if concept_is_ignored(conn, user_id, study_id):
                continue
            kg_id = find_concept(conn, norm(concept_label(conn, study_id)))
            if kg_id is not None:
                ids.add(canonical_concept_id(conn, kg_id))
    return sorted(ids)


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
        f"AND id IN ({page_points}) AND {_VISIBLE} ORDER BY {_CORE_FIRST}",
        params,
    )
    contexts = _rows(
        conn,
        "SELECT x.id, x.text, x.concept_id, x.topic_id FROM kg_contexts x "
        f"WHERE x.id IN ({page_contexts}) AND {_VISIBLE} "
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
    concepts = _rows(
        conn,
        "SELECT c.id, c.name, c.trust FROM kg_concepts c "
        "WHERE c.merged_into IS NULL AND c.id IN ("
        f"  SELECT concept_id FROM kg_points WHERE id IN ({page_points}) AND {_VISIBLE}"
        f"  UNION SELECT concept_id FROM kg_contexts WHERE id IN ({page_contexts}) AND {_VISIBLE}"
        "  UNION SELECT m.concept_id FROM kg_mentions m JOIN kg_sources s ON s.id = m.source_id "
        "  WHERE s.page_key = %(page_key)s AND s.user_id = %(user_id)s"
        "  UNION SELECT unnest(%(remembered)s::bigint[])"
        ") ORDER BY c.name, c.id",
        {**params, "remembered": remembered},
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
