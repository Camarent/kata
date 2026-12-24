"""Gap inputs for the course routes: the caller's visible concepts, named-id filter and carry-over of a course.

Database reads happen here; the rules come from `trainer.gaps`. `GapRuleError` propagates to the caller,
which answers it with 422.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any, NamedTuple

import psycopg

from kata_core.config import Config
from kata_core.knowledge.mastery import base_score
from kata_core.storage.concepts import gap_concept_rows
from kata_core.trainer.gaps import is_known, select_gaps
from kata_core.trainer.store import Course


class CarryOver(NamedTuple):
    carried: list[int]  # course concepts still to study (new or learning), in course order
    added: list[int]  # gap concepts that are not in the course
    dropped: list[int]  # course concepts now known, or no longer visible
    states: dict[str, str]
    labels: dict[str, str]
    scores: dict[str, float]


def gap_inputs(
    conn: psycopg.Connection[Any], user_id: int, cfg: Config
) -> tuple[dict[str, str], dict[str, float], dict[str, str]]:
    """States, scores and labels of the concepts visible to `user_id`, keyed by concept id as text.

    A concept without a mark is `new`. A concept without stored mastery starts at the base score of its state.
    """
    bases = {
        state: float(cfg.get("knowledge", f"base_{state}"))
        for state in ("known", "learning", "new")
    }
    rows = gap_concept_rows(conn, user_id)
    states: dict[str, str] = {}
    scores: dict[str, float] = {}
    labels: dict[str, str] = {}
    for cid, label, state, score in rows:
        key = str(cid)
        states[key] = str(state)
        labels[key] = str(label)
        scores[key] = float(score) if score is not None else base_score(str(state), bases)
    return states, scores, labels


def unknown_named_ids(
    requested: Iterable[str],
    states: dict[str, str],
    scores: dict[str, float],
    known_threshold: float,
) -> list[str]:
    """The named ids that are not known. An id not visible to the user is not known, so select_gaps answers 422."""
    return [
        cid
        for cid in requested
        if cid not in states or not is_known(states[cid], scores[cid], known_threshold)
    ]


def carry_over(
    conn: psycopg.Connection[Any], user_id: int, course: Course, cfg: Config
) -> CarryOver:
    """Split a course's concepts into carried, added and dropped against the caller's current state.

    Raises GapRuleError when the gap rule cannot select (the caller answers 422).
    """
    states, scores, labels = gap_inputs(conn, user_id, cfg)
    carried = [cid for cid in course.concept_ids if states.get(str(cid), "known") != "known"]
    dropped = [cid for cid in course.concept_ids if cid not in carried]
    known_threshold = float(cfg.get("knowledge", "known_threshold"))
    gaps_exist = any(
        not is_known(state, scores[key], known_threshold) for key, state in states.items()
    )
    added: list[int] = []
    if gaps_exist:
        chosen = select_gaps(
            states,
            scores,
            [],
            known_threshold,
            int(cfg.get("trainer", "max_concepts")),
        )
        added = [int(key) for key in chosen if int(key) not in carried]
    return CarryOver(carried, added, dropped, states, labels, scores)
