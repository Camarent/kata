"""Match reads: the open match questions.

Match questions carry no owner, so every reader sees them, as with concept names. Each function
returns plain dicts. Concept merges and concept identity reads live in the identity module.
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
