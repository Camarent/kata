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

from kata_core.graph import identity
from kata_core.graph.normalise import norm


@dataclass(frozen=True)
class ConceptResolution:
    """Matched canonical concept ids, in first-seen order without repeats, and the unmatched name count."""

    concept_ids: list[int] = field(default_factory=list)
    unmatched: int = 0


def resolve_concept_names(
    conn: psycopg.Connection[Any], user_id: int, names: Iterable[str]
) -> ConceptResolution:
    """Return the canonical concept ids that `names` match, and how many names matched nothing.

    Duplicate names (after norm) are looked up once. Two names that reach the same canonical
    concept give one id. A name with nothing to compare counts as unmatched.
    """
    norm_names: list[str] = []
    seen_names: set[str] = set()
    for name in names:
        norm_name = norm(name)
        if norm_name not in seen_names:
            seen_names.add(norm_name)
            norm_names.append(norm_name)
    index = identity.name_index(conn, user_id, [n for n in norm_names if n])
    ids: list[int] = []
    seen_ids: set[int] = set()
    unmatched = 0
    for norm_name in norm_names:
        concept_id = index.get(norm_name) if norm_name else None
        if concept_id is None:
            unmatched += 1
            continue
        if concept_id not in seen_ids:
            seen_ids.add(concept_id)
            ids.append(concept_id)
    return ConceptResolution(concept_ids=ids, unmatched=unmatched)
