"""Resolve concept names to kg concept ids: the one name resolver for study, goals, project check and transcripts.

A name matches a concept when its norm form equals the norm name or a norm alias of the concept.
A match is followed through merged_into to the canonical row. Names that match nothing are counted,
never created. This module only reads kg_ rows.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

import psycopg

from kata_core.graph.concepts import canonical_concept_id
from kata_core.graph.normalise import norm


@dataclass(frozen=True)
class ConceptResolution:
    """Matched canonical concept ids, in first-seen order without repeats, and the unmatched name count."""

    concept_ids: list[int] = field(default_factory=list)
    unmatched: int = 0


def _match_concept(conn: psycopg.Connection[Any], norm_name: str) -> int | None:
    row = conn.execute(
        "SELECT c.id FROM kg_concepts c WHERE c.norm_name = %(name)s "
        "UNION SELECT a.concept_id FROM kg_aliases a WHERE a.norm_alias = %(name)s "
        "ORDER BY 1 LIMIT 1",
        {"name": norm_name},
    ).fetchone()
    return None if row is None else int(row[0])


def resolve_concept_names(conn: psycopg.Connection[Any], names: Iterable[str]) -> ConceptResolution:
    """Return the canonical concept ids that `names` match, and how many names matched nothing.

    Duplicate names (after norm) are looked up once. Two names that reach the same canonical
    concept give one id. A name with nothing to compare counts as unmatched.
    """
    ids: list[int] = []
    seen_names: set[str] = set()
    seen_ids: set[int] = set()
    unmatched = 0
    for name in names:
        norm_name = norm(name)
        if norm_name in seen_names:
            continue
        seen_names.add(norm_name)
        if not norm_name:
            unmatched += 1
            continue
        found = _match_concept(conn, norm_name)
        if found is None:
            unmatched += 1
            continue
        concept_id = canonical_concept_id(conn, found)
        if concept_id not in seen_ids:
            seen_ids.add(concept_id)
            ids.append(concept_id)
    return ConceptResolution(concept_ids=ids, unmatched=unmatched)
