"""Resolve a word written on a page to one concept inside a topic (M20).

Order: a remembered choice (D38) wins; several candidate names ask the user which one; otherwise the
word or the name is looked up in the topic; then a concept of the same normalised name in another
visible topic of the same category (area) is reused; with no hit a private concept is created. A
concept the user ignores is still returned: the caller checks is_ignored and drops it. The topic must
be visible to the user. A word is only resolved among concepts of its own category, never another one.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass, field
from typing import Any

import psycopg

from kata_core.storage.concept_aliases import add_concept_alias, resolve_concept_raw
from kata_core.storage.concept_merges import canonical_of, effective_state
from kata_core.storage.concepts import (
    concept_is_ignored,
    concept_label,
    concept_row,
    create_concept,
    same_scope_label_rows,
    set_concept_definition,
)
from kata_core.storage.page_scan import get_choice
from kata_core.storage.taxonomy import topic_visible

MIN_CANDIDATES = 2
NAME_SYMBOLS_KEPT = frozenset("#+")


@dataclass(frozen=True)
class ResolvedItem:
    """The concept a written word stands for. concept_id is None while the user must pick one of
    `candidates`, a list of (concept_id, label)."""

    word: str
    concept_id: int | None
    label: str
    definition: str
    state: str | None
    candidates: list[tuple[int, str]] = field(default_factory=list)


def is_ignored(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> bool:
    """True when `user_id` ignores concept `concept_id` (concept_ignored)."""
    return concept_is_ignored(conn, user_id, concept_id)


def resolve_item(
    conn: psycopg.Connection[Any],
    user_id: int,
    topic_id: int,
    word: str,
    name: str | None = None,
    definition: str = "",
    candidates: list[str] | None = None,
) -> ResolvedItem:
    """Resolve `word` in `topic_id` for `user_id`. `name` is the concept name the page gives the word
    (defaults to `word`); `candidates` with two or more names asks the user to pick one.
    Raises LookupError when the topic is not visible to the user."""
    if not topic_visible(conn, user_id, topic_id):
        raise LookupError(f"topic {topic_id} is not visible to user {user_id}")
    label_name = name or word

    chosen = get_choice(conn, user_id, topic_id, word)
    if chosen is not None:
        return _item(conn, user_id, word, chosen, definition)

    if candidates is not None and len(candidates) >= MIN_CANDIDATES:
        options: list[tuple[int, str]] = []
        for option in candidates:
            option_id = resolve_concept_raw(conn, user_id, topic_id, option)
            if option_id is not None:
                option_id = canonical_of(conn, user_id, option_id)
            if option_id is None:
                option_id = _same_name_concept(conn, user_id, topic_id, option)
                if option_id is not None:
                    option_id = canonical_of(conn, user_id, option_id)
            if option_id is None:
                option_id = create_concept(conn, topic_id, option, owner_user_id=user_id)
            options.append((option_id, option))
        return ResolvedItem(
            word=word, concept_id=None, label=word, definition="", state=None, candidates=options
        )

    raw = resolve_concept_raw(conn, user_id, topic_id, word)
    if raw is not None:
        hit = canonical_of(conn, user_id, raw)
        return _item(conn, user_id, word, hit, definition, state_from=raw)

    raw = resolve_concept_raw(conn, user_id, topic_id, label_name)
    if raw is not None:
        hit = canonical_of(conn, user_id, raw)
        if word.lower() != _label(conn, hit).lower():
            try:
                add_concept_alias(conn, hit, word, owner_user_id=user_id)
            except ValueError:
                pass  # the alias is already there
        return _item(conn, user_id, word, hit, definition, state_from=raw)

    same_raw = _same_name_concept(conn, user_id, topic_id, label_name)
    if same_raw is not None:
        same = canonical_of(conn, user_id, same_raw)
        return _item(conn, user_id, word, same, definition, state_from=same_raw)

    new_id = create_concept(conn, topic_id, label_name, owner_user_id=user_id)
    return _item(conn, user_id, word, new_id, definition)


def normalise_name(name: str) -> str:
    """Return the comparison form of a concept name: punctuation becomes a space except `#` and
    `+` (so C, C# and C++ stay three names), the text is casefolded and runs of whitespace
    collapse to one space, with the ends stripped."""
    spaced = "".join(
        " " if unicodedata.category(ch).startswith("P") and ch not in NAME_SYMBOLS_KEPT else ch
        for ch in name
    )
    return " ".join(spaced.casefold().split())


def _same_name_concept(
    conn: psycopg.Connection[Any], user_id: int, topic_id: int, name: str
) -> int | None:
    """Return the first concept, by id, whose label has the same normalised name as `name` in any
    topic of the same category (area) that `user_id` can see. Returns None when there is none."""
    wanted = normalise_name(name)
    if not wanted:
        return None  # punctuation only: nothing to compare, never match every concept
    # Pre-filter in SQL by the longest word of the wanted name: a normalised label keeps that word
    # as a substring. Only ASCII labels are filtered (lower() equals casefold() there); any other
    # label is always fetched and compared in Python. normalise_name removes every LIKE wildcard.
    longest = max(wanted.split(), key=len, default="")
    for concept_id, label in same_scope_label_rows(conn, user_id, topic_id, longest):
        if normalise_name(label) == wanted:
            return concept_id
    return None


def _label(conn: psycopg.Connection[Any], concept_id: int) -> str:
    return concept_label(conn, concept_id)


def _item(
    conn: psycopg.Connection[Any],
    user_id: int,
    word: str,
    concept_id: int,
    definition: str,
    state_from: int | None = None,
) -> ResolvedItem:
    """Build the result for one concept. A definition is set only on a private concept that has none.
    The state is read through `state_from` (the raw matched id) when given, so a merged word still
    falls back to the merged concept's mark; `concept_id` stays the canonical one."""
    label, stored, owner = concept_row(conn, concept_id)
    if definition and stored == "" and owner is not None and owner == user_id:
        set_concept_definition(conn, user_id, concept_id, definition)
        stored = definition
    state = effective_state(conn, user_id, concept_id if state_from is None else state_from)
    return ResolvedItem(
        word=word,
        concept_id=concept_id,
        label=label,
        definition=stored,
        state=state,
    )
