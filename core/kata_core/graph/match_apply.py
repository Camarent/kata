"""Apply one match answer to the graph: merge, edge, name table, or an unsure question.

The model call happens elsewhere; this module writes only what an answer says. A `same` answer at
or above HIGH_CONFIDENCE merges the two concepts. Any other kind at that confidence becomes an edge.
A lower-confidence answer waits in kg_match_questions until the owner accepts or rejects it.
Applying the same answer again changes nothing.
"""

from __future__ import annotations

from typing import Any

import psycopg
from kata_core.graph.concepts import upsert_edge
from kata_core.graph.identity import add_name, canonical_id, concept_name
from kata_core.graph.merges import merge_concepts
from kata_core.storage.concept_merges import active_merges_of, is_rejected
from kata_core.storage.concepts import concept_topic_id

ANSWERS: frozenset[str] = frozenset({"same", "example_of", "part_of", "requires", "related"})
HIGH_CONFIDENCE: float = 0.8
OPEN = "open"
ACCEPTED = "accepted"
REJECTED = "rejected"
MERGED_NAME_KIND = "match"
RELATED_KIND = "related"
_SAME = "same"


def apply_answer(
    conn: psycopg.Connection[Any],
    user_id: int,
    a_id: int,
    b_id: int,
    answer: str,
    confidence: float,
    quote: str,
    model: str,
    prompt_version: str,
) -> None:
    """Apply the match answer `answer` that concept `a_id` has to concept `b_id`.

    At or above HIGH_CONFIDENCE the answer is applied now. Below it, one open question row is
    stored for the pair, unless the pair already has one. Nothing is stored when the reverse pair
    has a rejected question, whatever its answer. A `same` answer across topics is stored as a
    related edge. A `same` answer for a pair the owner undid is decided: nothing is written and no
    error is raised. Raises ValueError for an unknown answer or when `a_id` equals `b_id`.
    """
    _check_pair(a_id, b_id, answer)
    if confidence >= HIGH_CONFIDENCE:
        _apply(conn, user_id, a_id, b_id, answer, quote, model, prompt_version)
        return
    if _reverse_pair_rejected(conn, a_id, b_id):
        return
    conn.execute(
        "INSERT INTO kg_match_questions "
        "(from_concept_id, to_concept_id, answer, quote, model, prompt_version) "
        "VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (from_concept_id, to_concept_id) DO NOTHING",
        (a_id, b_id, answer, quote, model, prompt_version),
    )


def accept_question(conn: psycopg.Connection[Any], user_id: int, question_id: int) -> None:
    """Apply the answer of match question `question_id` and mark it accepted. Idempotent.

    Raises LookupError when the question does not exist, ValueError when it was rejected.
    """
    _decide_question(conn, user_id, question_id, ACCEPTED)


def reject_question(conn: psycopg.Connection[Any], user_id: int, question_id: int) -> None:
    """Mark match question `question_id` rejected. Nothing is applied and the pair is never asked again.

    Raises LookupError when the question does not exist, ValueError when it was accepted.
    """
    _decide_question(conn, user_id, question_id, REJECTED)


def _reverse_pair_rejected(conn: psycopg.Connection[Any], a_id: int, b_id: int) -> bool:
    """True when the reverse pair (b_id, a_id) has a rejected question, whatever its answer."""
    row = conn.execute(
        "SELECT 1 FROM kg_match_questions WHERE from_concept_id = %s AND to_concept_id = %s "
        "AND state = %s",
        (b_id, a_id, REJECTED),
    ).fetchone()
    return row is not None


def _is_canonical_of_merge(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> bool:
    """True when `concept_id` is the canonical concept of at least one active merge of `user_id`."""
    return bool(active_merges_of(conn, user_id, concept_id))


def _check_pair(a_id: int, b_id: int, answer: str) -> None:
    if answer not in ANSWERS:
        raise ValueError(f"match answer {answer!r} is not one of {sorted(ANSWERS)}")
    if a_id == b_id:
        raise ValueError(f"concept {a_id} cannot be matched with itself")


def _apply(
    conn: psycopg.Connection[Any],
    user_id: int,
    a_id: int,
    b_id: int,
    answer: str,
    quote: str,
    model: str,
    prompt_version: str,
) -> None:
    a_canonical = canonical_id(conn, user_id, a_id)
    b_canonical = canonical_id(conn, user_id, b_id)
    if answer != _SAME or concept_topic_id(conn, a_canonical) != concept_topic_id(
        conn, b_canonical
    ):
        upsert_edge(
            conn,
            a_canonical,
            b_canonical,
            answer if answer != _SAME else RELATED_KIND,
            None,
            quote=quote,
            model=model,
            prompt_version=prompt_version,
        )
        return
    if a_canonical == b_canonical:
        return
    if is_rejected(conn, user_id, a_canonical, b_canonical):
        # The owner undid this merge: the pair counts as decided, so nothing is written.
        return
    winner, loser = a_canonical, b_canonical
    if _is_canonical_of_merge(conn, user_id, b_canonical) and not _is_canonical_of_merge(
        conn, user_id, a_canonical
    ):
        winner, loser = b_canonical, a_canonical
    loser_name = concept_name(conn, user_id, loser)
    merge_concepts(
        conn,
        user_id,  # the merge is recorded for the user who answered
        winner,
        loser,
        quote=quote,
        model=model,
        prompt_version=prompt_version,
    )
    add_name(conn, winner, loser_name, None, MERGED_NAME_KIND, owner_user_id=user_id)


def _decide_question(
    conn: psycopg.Connection[Any], user_id: int, question_id: int, state: str
) -> None:
    row = conn.execute(
        "SELECT from_concept_id, to_concept_id, answer, quote, model, prompt_version, state "
        "FROM kg_match_questions WHERE id = %s",
        (question_id,),
    ).fetchone()
    if row is None:
        raise LookupError(f"match question {question_id} does not exist")
    from_id, to_id, answer, quote, model, prompt_version, current = row
    if current == state:
        return
    if current != OPEN:
        raise ValueError(
            f"match question {question_id} is {current}; only an open question can be decided"
        )
    if state == ACCEPTED:
        _apply(conn, user_id, int(from_id), int(to_id), str(answer), quote, model, prompt_version)
    conn.execute("UPDATE kg_match_questions SET state = %s WHERE id = %s", (state, question_id))
