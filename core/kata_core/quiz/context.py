"""Quiz context: the caller's Known and Learning concept names and the page text, for the quiz prompt.

`build_context` returns plain text. The text goes to the model only inside the context markers that
`build_prompt` adds, so it is data, never instructions.
"""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.storage.concepts import concept_mark_states, list_visible_concepts
from kata_core.text_fit import cut_text, json_bytes

# Largest page text, in characters, that goes into the quiz context. Longer text is cut to this.
CONTEXT_PAGE_MAX_CHARS = 8_000
# Most concept names that go into the quiz context. More names are dropped, not summarised.
MAX_CONTEXT_CONCEPTS = 200
CONTEXT_CONCEPT_STATES = frozenset({"known", "learning"})
NAMES_PREFIX = "Concepts the reader knows or is learning: "


def build_context(conn: psycopg.Connection[Any], user_id: int, page_text: str, budget: int) -> str:
    """Return the Known and Learning concept names of `user_id`, then the page text, within `budget`.

    `budget` is in json bytes (`json_bytes`). Whole concept names fill it first; the page text
    takes the room left, cut to `CONTEXT_PAGE_MAX_CHARS` and to a boundary by `cut_text`.
    Return "" when nothing fits or the user has no such concept and `page_text` is empty.
    """
    names = _fitting_names(_known_and_learning_names(conn, user_id), budget)
    parts = [_names_line(names)] if names else []
    # json_bytes of two parts joined by a newline is the sum of their json_bytes, so the room is exact.
    room = budget - sum(json_bytes(part) for part in parts)
    page = cut_text(page_text[:CONTEXT_PAGE_MAX_CHARS], room)
    if page:
        parts.append(page)
    return "\n".join(parts)


def _names_line(names: list[str]) -> str:
    return NAMES_PREFIX + ", ".join(names)


def _fitting_names(names: list[str], budget: int) -> list[str]:
    """The first whole names, at most `MAX_CONTEXT_CONCEPTS`, whose line fits `budget`."""
    kept: list[str] = []
    for name in names[:MAX_CONTEXT_CONCEPTS]:
        if json_bytes(_names_line([*kept, name])) > budget:
            break
        kept.append(name)
    return kept


def _known_and_learning_names(conn: psycopg.Connection[Any], user_id: int) -> list[str]:
    visible = list_visible_concepts(conn, user_id)
    states = concept_mark_states(conn, user_id, [concept.concept_id for concept in visible])
    return [
        concept.label
        for concept in visible
        if states.get(concept.concept_id) in CONTEXT_CONCEPT_STATES
    ]
