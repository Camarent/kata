"""Automatic concept merge on scan extract output (D53).

The worker may say a concept is the same as another concept of the topic (`same_as`: a name and a
confidence). The payload is untrusted, so this module validates it again here. A merge is recorded
only when the confidence reaches the configured threshold, the target exists in the topic and is not
the concept itself, neither concept is ignored, and the pair was not undone before. Any failure merges
nothing and returns None.
"""

from __future__ import annotations

import math
from typing import Any

import psycopg

from kata_core.scan.resolve import is_ignored
from kata_core.storage.concept_aliases import resolve_concept
from kata_core.storage.concept_merges import record_merge

MAX_NAME_CHARS = 200


def _parse_same_as(same_as: object) -> tuple[str, float] | None:
    """Return (name, confidence) of a valid `same_as` object, or None for anything else."""
    if not isinstance(same_as, dict):
        return None
    name: Any = same_as.get("name")
    confidence: Any = same_as.get("confidence")
    if not isinstance(name, str) or not 1 <= len(name) <= MAX_NAME_CHARS:
        return None
    if isinstance(confidence, bool) or not isinstance(confidence, int | float):
        return None
    value = float(confidence)
    if math.isnan(value) or not 0.0 <= value <= 1.0:
        return None
    return name, value


def maybe_merge(
    conn: psycopg.Connection[Any],
    user_id: int,
    topic_id: int,
    concept_id: int,
    same_as: object,
    threshold: float,
) -> int | None:
    """Merge `concept_id` into the concept `same_as` names, when the checks pass. Return the merge id,
    or None when nothing was merged."""
    parsed = _parse_same_as(same_as)
    if parsed is None:
        return None
    name, confidence = parsed
    if confidence < threshold or is_ignored(conn, user_id, concept_id):
        return None
    target_id = resolve_concept(conn, user_id, topic_id, name)
    if target_id is None or target_id == concept_id or is_ignored(conn, user_id, target_id):
        return None
    try:
        return record_merge(conn, user_id, target_id, concept_id, confidence)
    except (LookupError, ValueError):
        # Not visible, other topic, undone pair or a chain: the concept stays as the page wrote it.
        return None
