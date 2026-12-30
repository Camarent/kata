"""Graph row identity on the one concept store: concept identity reads, per-user concept merges
and topic paths over categories, topics and concept_aliases.

Merges live in concept_merges, one row per user, recorded through
core/kata_core/storage/concept_merges.py record_merge; nothing moves a row. Every public
function takes `user_id` where the store is per-user. Name lookup compares the norm of labels
and aliases of the concepts visible to the user, in Python; no normalised column is stored.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from typing import Any

import psycopg

from kata_core.graph.concepts import returned_id
from kata_core.graph.normalise import norm
from kata_core.graph.versions import set_trust_row, write_version
from kata_core.storage.concept_merges import (
    canonical_of as study_canonical_of,
)
from kata_core.storage.concepts import concept_is_ignored, concept_visible
from kata_core.storage.taxonomy import ensure_category, ensure_topic, find_category

# A point is visible to `user_id` when it is shared or owned by that user. Shared by the point reads.
POINT_VISIBLE = "(owner_user_id IS NULL OR owner_user_id = %(user_id)s)"
# A concept is visible when shared or owned by `user_id`, over a topic visible to that user.
CONCEPT_VISIBLE = (
    "(c.owner_user_id IS NULL OR c.owner_user_id = %(user_id)s) "
    "AND EXISTS (SELECT 1 FROM topics t WHERE t.id = c.topic_id "
    "AND (t.owner_user_id IS NULL OR t.owner_user_id = %(user_id)s))"
)
# The concept `ref` and the concepts actively merged into it for `%(user_id)s`, ids only.
_SELF_AND_MERGED = (
    "(SELECT k.id FROM concepts k WHERE k.id = {c} OR k.id IN "
    "(SELECT m.merged_id FROM concept_merges m "
    "WHERE m.user_id = %(user_id)s AND m.canonical_id = {c} AND m.undone_at IS NULL))"
)
# A concept actively merged away for `%(user_id)s`.
_MERGED_AWAY = (
    "EXISTS (SELECT 1 FROM concept_merges m WHERE m.user_id = %(user_id)s "
    "AND m.merged_id = {c} AND m.undone_at IS NULL)"
)
# Score recorded for an explicit merge: the full score.
MERGE_SCORE_FULL = 1.0


def member_concepts_sql(ref: str) -> str:
    """Return an SQL subquery of the concept `ref` and the concepts merged straight into it, ids only."""
    return _SELF_AND_MERGED.format(c=ref)


def concept_exists(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> bool:
    """Return True when `concept_id` is a concept row visible to `user_id`."""
    return concept_visible(conn, user_id, concept_id)


def concept_name(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str:
    """The stored label of `concept_id`. Raises LookupError when no concept has that id."""
    row = conn.execute("SELECT label FROM concepts WHERE id = %s", (concept_id,)).fetchone()
    if row is None:
        raise LookupError(f"concept {concept_id} does not exist")
    return str(row[0])


def canonical_id(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> int:
    """Return the canonical concept of `concept_id` for `user_id`: its active merge target, or itself."""
    return study_canonical_of(conn, user_id, concept_id)


def merged_group(conn: psycopg.Connection[Any], user_id: int, canonical: int) -> list[int]:
    """Return `canonical` and every row actively merged into it for `user_id`, in id order."""
    rows = conn.execute(
        "WITH RECURSIVE members(id) AS ("
        " SELECT %s::bigint"
        " UNION"
        " SELECT m.merged_id FROM concept_merges m JOIN members ON m.canonical_id = members.id"
        " WHERE m.user_id = %s AND m.undone_at IS NULL)"
        " SELECT id FROM members ORDER BY id",
        (canonical, user_id),
    ).fetchall()
    return [int(r[0]) for r in rows]


def live_ids(
    conn: psycopg.Connection[Any], user_id: int, concept_ids: Iterable[int]
) -> dict[int, int]:
    """Map each id to the live row at the end of its merge chain for `user_id`.

    An id with no chain end (a missing row or a merge cycle) maps to itself.
    """
    ids = list(concept_ids)
    if not ids:
        return {}
    live = {concept_id: concept_id for concept_id in ids}
    # Walk each existing id along its active merges. A cycle flags the walk; an id whose walk
    # flagged a cycle keeps its own id. A self-merge row is not an edge.
    rows = conn.execute(
        "WITH RECURSIVE walk(start, cur, path, cyclic) AS ("
        " SELECT c.id, c.id, ARRAY[c.id]::bigint[], FALSE FROM concepts c WHERE c.id = ANY(%(ids)s)"
        " UNION ALL"
        " SELECT w.start, m.canonical_id, w.path || m.canonical_id, m.canonical_id = ANY(w.path)"
        " FROM walk w JOIN concept_merges m ON m.merged_id = w.cur"
        " WHERE m.user_id = %(u)s AND m.undone_at IS NULL AND m.canonical_id <> w.cur"
        " AND NOT w.cyclic)"
        " SELECT w.start, w.cur FROM walk w"
        " WHERE NOT EXISTS (SELECT 1 FROM walk x WHERE x.start = w.start AND x.cyclic)"
        " AND NOT EXISTS (SELECT 1 FROM concept_merges m WHERE m.merged_id = w.cur"
        " AND m.user_id = %(u)s AND m.undone_at IS NULL AND m.canonical_id <> w.cur)",
        {"ids": ids, "u": user_id},
    ).fetchall()
    for start, end in rows:
        live[int(start)] = int(end)
    return live


def _visible_name_rows(
    conn: psycopg.Connection[Any], user_id: int | None
) -> tuple[list[tuple[int, str]], list[tuple[int, str]]]:
    """Return (label rows, alias rows) as (concept_id, text) of the concepts visible to `user_id`.

    Without `user_id` only shared rows are visible. Each list is in id order.
    """
    labels = conn.execute(
        f"SELECT c.id, c.label FROM concepts c WHERE {CONCEPT_VISIBLE} ORDER BY c.id",
        {"user_id": user_id},
    ).fetchall()
    aliases = conn.execute(
        "SELECT a.concept_id, a.alias FROM concept_aliases a JOIN concepts c ON c.id = a.concept_id "
        f"WHERE {CONCEPT_VISIBLE} AND (a.owner_user_id IS NULL OR a.owner_user_id = %(user_id)s) "
        "ORDER BY a.id",
        {"user_id": user_id},
    ).fetchall()
    return [(int(r[0]), str(r[1])) for r in labels], [(int(r[0]), str(r[1])) for r in aliases]


def _name_hits(
    conn: psycopg.Connection[Any],
    user_id: int | None,
    norm_names: Iterable[str],
    *,
    labels_only: bool = False,
) -> dict[str, int]:
    """Map each normalised name to the concept id that wins it: a label beats an alias, then the lowest id.

    Only names in `norm_names` are looked up; names that match nothing are absent. The result holds
    the matched row's own id, not its canonical id. With `labels_only`, aliases do not count.
    """
    names = {n for n in norm_names if n}
    if not names:
        return {}
    labels, aliases = _visible_name_rows(conn, user_id)
    kinds = [labels] if labels_only else [labels, aliases]
    hits: dict[str, int] = {}
    for rows in kinds:
        lowest: dict[str, int] = {}
        for concept_id, text in rows:
            matched = norm(text)
            if matched in names and (matched not in lowest or concept_id < lowest[matched]):
                lowest[matched] = concept_id
        for matched, concept_id in lowest.items():
            hits.setdefault(matched, concept_id)
    return hits


def name_index(
    conn: psycopg.Connection[Any], user_id: int, norm_names: Iterable[str]
) -> dict[str, int]:
    """Map each normalised name that a visible concept label or alias equals to that concept's canonical id.

    The concept that wins a name follows `lookup_name`: a label beats an alias, then the lowest id.
    Names that match nothing are absent from the result. Labels and aliases are normalised in
    Python; no norm column is stored.
    """
    hits = _name_hits(conn, user_id, norm_names)
    return {matched: study_canonical_of(conn, user_id, cid) for matched, cid in hits.items()}


def same_name_ids(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> list[int]:
    """The live ids of the other concepts of `concept_id`'s topic that share a norm label or alias with it.

    Only concepts of the same topic, visible to `user_id`, count; another topic never matches. Each
    match is followed to its live row (see live_ids). The result is in id order, without `concept_id`
    and without its own canonical concept. Reads only.
    """
    labels, aliases = _visible_name_rows(conn, user_id)
    topic_row = conn.execute(
        "SELECT topic_id FROM concepts WHERE id = %s", (concept_id,)
    ).fetchone()
    if topic_row is None:
        return []
    same_topic = {
        int(row[0])
        for row in conn.execute(
            f"SELECT c.id FROM concepts c WHERE c.topic_id = %(topic)s AND {CONCEPT_VISIBLE}",
            {"topic": topic_row[0], "user_id": user_id},
        ).fetchall()
    }
    own_names = {norm(text) for cid, text in labels + aliases if cid == concept_id}
    matched = {
        cid
        for cid, text in labels + aliases
        if cid in same_topic and cid != concept_id and norm(text) in own_names
    }
    if not matched:
        return []
    live = live_ids(conn, user_id, matched)
    own_canonical = canonical_id(conn, user_id, concept_id)
    return sorted({live[cid] for cid in matched} - {concept_id, own_canonical})


def nearest_live(
    conn: psycopg.Connection[Any],
    user_id: int,
    embedder_name: str,
    query: Any,
    exclude_id: int,
    k: int,
) -> list[int]:
    """Up to `k` unmerged concept ids whose stored vector from `embedder_name` is nearest `query`.

    `query` is a vector value; `exclude_id` is never returned. Unmerged means no active merge for
    `user_id`. Vectors from other embedders are not candidates.
    """
    rows = conn.execute(
        "SELECT v.concept_id FROM kg_concept_vectors v "
        "JOIN concepts c ON c.id = v.concept_id "
        "WHERE v.embedder = %(embedder)s AND v.concept_id <> %(exclude_id)s "
        f"AND NOT {_MERGED_AWAY.format(c='v.concept_id')} "
        f"AND {CONCEPT_VISIBLE} "
        "ORDER BY v.embedding <=> %(query)s::vector, v.concept_id LIMIT %(k)s",
        {
            "embedder": embedder_name,
            "exclude_id": exclude_id,
            "user_id": user_id,
            "query": query,
            "k": k,
        },
    ).fetchall()
    return [int(row[0]) for row in rows]


def visible_trust(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str | None:
    """Return the trust of `concept_id` when the user sees at least one of its points, else None.

    A point is visible when shared or owned by `user_id`. A concept has no owner column.
    """
    row = conn.execute(
        "SELECT c.trust FROM concepts c WHERE c.id = %s AND EXISTS ("
        "SELECT 1 FROM kg_points p WHERE p.concept_id = c.id "
        "AND (p.owner_user_id IS NULL OR p.owner_user_id = %s))",
        (concept_id, user_id),
    ).fetchone()
    return None if row is None else str(row[0])


def set_trust(conn: psycopg.Connection[Any], user_id: int, concept_id: int, trust: str) -> None:
    """Set the trust of a concept row. Writes an update version row when the trust changed."""
    set_trust_row(conn, "concepts", "concept", concept_id, trust)


def lock_concept(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> None:
    """Lock the concept row until the transaction ends, so concurrent reviews run one after the other."""
    conn.execute("SELECT 1 FROM concepts WHERE id = %s FOR UPDATE", (concept_id,)).fetchone()


def lookup_name(conn: psycopg.Connection[Any], user_id: int, norm_name: str) -> int | None:
    """Return the canonical concept id whose visible label or alias has comparison form `norm_name`.

    Returns None when no visible concept has that form or `norm_name` is empty. A label match
    wins over an alias match; the lowest id of each kind is used.
    """
    hits = _name_hits(conn, user_id, [norm_name])
    if norm_name not in hits:
        return None
    return study_canonical_of(conn, user_id, hits[norm_name])


def concept_name_trust(
    conn: psycopg.Connection[Any], user_id: int, canonical: int
) -> tuple[Any, Any] | None:
    """Return (label, trust) of the concept row `canonical`, or None when there is no such row."""
    row = conn.execute("SELECT label, trust FROM concepts WHERE id = %s", (canonical,)).fetchone()
    return None if row is None else (row[0], row[1])


def remembered_listed_concept_ids(
    conn: psycopg.Connection[Any], user_id: int, study_ids: Iterable[int]
) -> list[int]:
    """Return the canonical concept ids of the study concepts in `study_ids` that the user does not ignore.

    Each study concept is followed to its canonical id and skipped when the user ignores it. Study and
    graph concepts are one store, so no name lookup is needed. Reads only: no row is created.
    """
    ids: set[int] = set()
    for remembered_id in study_ids:
        study_id = study_canonical_of(conn, user_id, remembered_id)
        if not concept_is_ignored(conn, user_id, study_id):
            ids.add(study_id)
    return sorted(ids)


def find_concept(
    conn: psycopg.Connection[Any], norm_name: str, *, user_id: int | None = None
) -> int | None:
    """Return the id of a visible concept whose norm label or norm alias is `norm_name`, or None.

    Visible rows are the shared ones (`owner_user_id` NULL) and those `user_id` owns; without
    `user_id` only shared rows match. A label match wins over an alias match. Reads only.
    """
    return _name_hits(conn, user_id, [norm_name]).get(norm_name)


def concept_id_by_norm_name(
    conn: psycopg.Connection[Any], norm_name: str, *, user_id: int | None = None
) -> int | None:
    """Return the lowest id of a visible concept whose own norm label is `norm_name`, or None.

    Visibility is as in find_concept. Aliases do not count here: use find_concept for a name or
    alias match. Reads only.
    """
    return _name_hits(conn, user_id, [norm_name], labels_only=True).get(norm_name)


def add_name(
    conn: psycopg.Connection[Any],
    concept_id: int,
    name: str,
    source_id: int | None,
    kind: str,
    owner_user_id: int | None = None,
) -> None:
    """Store `name` as a surface form of `concept_id` in concept_aliases, once.

    `owner_user_id` None stores a shared alias; a user id stores a private alias visible only to
    that user. A name whose norm equals the concept's own label norm is not stored.
    """
    norm_alias = norm(name)
    if not norm_alias:
        return
    row = conn.execute(
        "SELECT label, topic_id FROM concepts WHERE id = %s", (concept_id,)
    ).fetchone()
    if row is None or norm(str(row[0])) == norm_alias:
        return
    conn.execute(
        "INSERT INTO concept_aliases (concept_id, topic_id, alias, owner_user_id) "
        "VALUES (%s, %s, %s, %s) "
        "ON CONFLICT (topic_id, lower(alias), coalesce(owner_user_id, 0)) DO NOTHING",
        (concept_id, row[1], name, owner_user_id),
    )


def ensure_topic_path(conn: psycopg.Connection[Any], path: Sequence[str]) -> int:
    """Return the id of the last topic of `path`, creating missing levels.

    `path[0]` is the category name. Every later name is a topic of that category, so names after
    the first are siblings under the category, not a nested chain; the last name is returned. A
    path of one name is a topic of that name in the category of that name.
    """
    if not path:
        raise ValueError("topic path is empty")
    category_id = _ensure_category(conn, path[0])
    topic_id = _ensure_topic(conn, category_id, path[1] if len(path) > 1 else path[0])
    for name in path[2:]:
        topic_id = _ensure_topic(conn, category_id, name)
    return topic_id


def _ensure_category(conn: psycopg.Connection[Any], name: str) -> int:
    if not norm(name):
        raise ValueError(f"category name {name!r} has nothing to compare")
    found = find_category(conn, name)
    if found is not None:
        return found[0]
    category_id = ensure_category(conn, name)
    write_version(
        conn,
        "topic",
        -category_id,
        "create",
        None,
        {"name": name, "category_id": category_id},
    )
    return category_id


def _ensure_topic(conn: psycopg.Connection[Any], category_id: int, name: str) -> int:
    if not norm(name):
        raise ValueError(f"topic name {name!r} has nothing to compare")
    existing = conn.execute(
        "SELECT id FROM topics WHERE category_id = %s AND lower(label) = lower(%s) "
        "AND owner_user_id IS NULL",
        (category_id, name),
    ).fetchone()
    if existing is not None:
        return int(existing[0])
    topic_id = ensure_topic(conn, category_id, name)
    write_version(
        conn,
        "topic",
        topic_id,
        "create",
        None,
        {"label": name, "category_id": category_id},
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
    user_id: int | None = None,
) -> int:
    """Return the concept id for `name` under `topic_id`, creating it when no label or alias matches.

    `page_concept_id` is the id the page carries for the concept: when a concept row has that id,
    its canonical id for `user_id` is returned (the id itself when `user_id` is None or no merge
    applies). Otherwise a name or alias match resolves an existing concept visible to
    `user_id` (see find_concept), records the scanned surface form in concept_aliases of the
    matched row and returns that row's canonical id for `user_id`.
    Raises ValueError when `name` has nothing to compare.
    """
    if page_concept_id is not None:
        row = conn.execute("SELECT 1 FROM concepts WHERE id = %s", (page_concept_id,)).fetchone()
        if row is not None:
            if user_id is None:
                return page_concept_id
            return canonical_id(conn, user_id, page_concept_id)
    norm_name = norm(name)
    if not norm_name:
        raise ValueError(f"concept name {name!r} has nothing to compare")
    found = find_concept(conn, norm_name, user_id=user_id)
    if found is None:
        concept_id = returned_id(
            conn.execute(
                "INSERT INTO concepts (topic_id, label, owner_user_id) VALUES (%s, %s, NULL) RETURNING id",
                (topic_id, name),
            ).fetchone()
        )
        write_version(
            conn,
            "concept",
            concept_id,
            "create",
            None,
            {"label": name, "topic_id": topic_id},
        )
        return concept_id
    add_name(conn, found, name, source_id, "scan")
    if user_id is None:
        return found
    return canonical_id(conn, user_id, found)
