"""Quiz context: the caller's Known and Learning concept names and the page text, for the quiz prompt.

`build_context` returns plain text. The text goes to the model only inside the context markers that
`build_prompt` adds, so it is data, never instructions.
"""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.storage.concepts import concept_mark_states, list_visible_concepts

# Largest page text, in characters, that goes into the quiz context. Longer text is cut to this.
CONTEXT_PAGE_MAX_CHARS = 8_000
# Most concept names that go into the quiz context. More names are dropped, not summarised.
MAX_CONTEXT_CONCEPTS = 200
CONTEXT_CONCEPT_STATES = frozenset({"known", "learning"})


def build_context(conn: psycopg.Connection[Any], user_id: int, page_text: str) -> str:
    """Return the Known and Learning concept names of `user_id`, then the page text cut to the cap.

    Return "" when the user has no such concept and `page_text` is empty.
    """
    names = _known_and_learning_names(conn, user_id)[:MAX_CONTEXT_CONCEPTS]
    page = page_text[:CONTEXT_PAGE_MAX_CHARS]
    parts = []
    if names:
        parts.append("Concepts the reader knows or is learning: " + ", ".join(names))
    if page:
        parts.append(page)
    return "\n".join(parts)


def _known_and_learning_names(conn: psycopg.Connection[Any], user_id: int) -> list[str]:
    visible = list_visible_concepts(conn, user_id)
    states = concept_mark_states(conn, user_id, [concept.concept_id for concept in visible])
    return [
        concept.label
        for concept in visible
        if states.get(concept.concept_id) in CONTEXT_CONCEPT_STATES
    ]
