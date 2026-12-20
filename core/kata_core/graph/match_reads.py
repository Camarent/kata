"""Match reads: the open match questions, and the merges of a concept with their answer.

Match questions and merges carry no owner, so every reader sees them, as with concept names.
Each function returns plain dicts; `undone` is True once the merge has an `undone_at` time.
"""

from __future__ import annotations

from typing import Any

import psycopg


def list_open_questions(conn: psycopg.Connection[Any]) -> list[dict[str, Any]]:
    """Return the match questions still waiting for an answer, oldest first."""
    rows = conn.execute(
        "SELECT id, from_concept_id, to_concept_id, answer, quote, model, prompt_version "
        "FROM kg_match_questions WHERE state = 'open' ORDER BY id"
    ).fetchall()
    return [_question(row) for row in rows]


def _question(row: tuple[Any, ...]) -> dict[str, Any]:
    question_id, from_id, to_id, answer, quote, model, prompt_version = row
    return {
        "id": int(question_id),
        "from_concept_id": int(from_id),
        "to_concept_id": int(to_id),
        "answer": str(answer),
        "quote": quote,
        "model": model,
        "prompt_version": prompt_version,
    }


def concept_exists(conn: psycopg.Connection[Any], concept_id: int) -> bool:
    """True when a concept row has `concept_id`, merged or not."""
    return (
        conn.execute("SELECT 1 FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone()
        is not None
    )


def list_concept_merges(conn: psycopg.Connection[Any], concept_id: int) -> list[dict[str, Any]]:
    """Return every concept merge that touches `concept_id`, active or undone, newest first."""
    rows = conn.execute(
        "SELECT id, canonical_id, merged_id, quote, model, prompt_version, undone_at "
        "FROM kg_merges WHERE entity = 'concept' AND (canonical_id = %s OR merged_id = %s) "
        "ORDER BY id DESC",
        (concept_id, concept_id),
    ).fetchall()
    return [_merge(row) for row in rows]


def get_merge(conn: psycopg.Connection[Any], merge_id: int) -> dict[str, Any] | None:
    """Return the concept merge `merge_id`, or None when no concept merge has that id."""
    row = conn.execute(
        "SELECT id, canonical_id, merged_id, quote, model, prompt_version, undone_at "
        "FROM kg_merges WHERE entity = 'concept' AND id = %s",
        (merge_id,),
    ).fetchone()
    return None if row is None else _merge(row)


def _merge(row: tuple[Any, ...]) -> dict[str, Any]:
    merge_id, canonical_id, merged_id, quote, model, prompt_version, undone_at = row
    return {
        "id": int(merge_id),
        "canonical_id": int(canonical_id),
        "merged_id": int(merged_id),
        "quote": quote,
        "model": model,
        "prompt_version": prompt_version,
        "undone": undone_at is not None,
    }
