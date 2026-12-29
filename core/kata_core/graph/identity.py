"""Concept identity reads and trust writes for the study side: the one place that names kg_concepts
and kg_aliases for study code.

Every public function takes `user_id`. The old schema has no per-user concept rows, so `user_id`
is not used yet; it is in the signature so the later schema change does not move the callers.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

import psycopg

from kata_core.graph.concepts import canonical_concept_id, concept_name as _concept_name
from kata_core.graph.points import set_row_trust


def concept_exists(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> bool:
    """Return True when `concept_id` is a concept row."""
    row = conn.execute("SELECT 1 FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone()
    return row is not None


def concept_name(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str:
    """The stored name of `concept_id`. Raises LookupError when no concept has that id."""
    return _concept_name(conn, concept_id)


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
    set_row_trust(conn, "kg_concepts", concept_id, trust)


def lock_concept(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> None:
    """Lock the concept row until the transaction ends, so concurrent reviews run one after the other."""
    conn.execute("SELECT 1 FROM kg_concepts WHERE id = %s FOR UPDATE", (concept_id,)).fetchone()
