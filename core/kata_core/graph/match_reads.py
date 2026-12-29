"""Match reads: the open match questions.

Match questions carry no owner. The routes filter them by the visibility of their two concepts, so
this module returns every row and the caller decides what to show. Each function returns plain
dicts. Concept merges and concept identity reads live in the identity module.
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


def question_concepts(conn: psycopg.Connection[Any], question_id: int) -> tuple[int, int] | None:
    """Return (from_concept_id, to_concept_id) of match question `question_id`, or None when absent."""
    row = conn.execute(
        "SELECT from_concept_id, to_concept_id FROM kg_match_questions WHERE id = %s",
        (question_id,),
    ).fetchone()
    return None if row is None else (int(row[0]), int(row[1]))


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
