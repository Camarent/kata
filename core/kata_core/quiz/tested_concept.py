"""The concept a choice question tests: the visible concept whose label occurs in the question.

`find` checks the right choice first, then the question, then the quote. In each text the label
must occur as whole words, compared in the `norm` form. The longest label wins, then the lowest id.
"""

from __future__ import annotations

import re
from typing import Any

import psycopg

from kata_core.graph.normalise import KEEP_AT_EDGE, norm
from kata_core.storage.concepts import VisibleConcept, list_visible_concepts

# A label does not match inside a longer name such as "C#" or "C++": these symbols count as word characters.
_EDGE_CLASS = "".join(re.escape(ch) for ch in sorted(KEEP_AT_EDGE))


def find(
    conn: psycopg.Connection[Any],
    user_id: int,
    question: str,
    right_choice: str,
    quote: str,
) -> VisibleConcept | None:
    """Return the concept `user_id` can see that the question tests, or None when no label occurs."""
    concepts = list_visible_concepts(conn, user_id)
    for text in (right_choice, question, quote):
        hit = _longest_label_in(concepts, norm(text))
        if hit is not None:
            return hit
    return None


def _longest_label_in(concepts: list[VisibleConcept], text: str) -> VisibleConcept | None:
    hits = [concept for concept in concepts if _whole_word_in(norm(concept.label), text)]
    if not hits:
        return None
    return min(hits, key=lambda concept: (-len(norm(concept.label)), concept.concept_id))


def _whole_word_in(label: str, text: str) -> bool:
    if not label:
        return False
    pattern = rf"(?<![\w{_EDGE_CLASS}]){re.escape(label)}(?![\w{_EDGE_CLASS}])"
    return re.search(pattern, text) is not None
