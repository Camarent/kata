"""Plan the lessons of a goal's path: the goal's concepts not known, in outline order.

Reads only: no write, no job, no model call. The concepts come from the goal (`goal_concepts`),
their states and labels from `gap_inputs`, their topics from `concepts`, and the requires edges
from `requires_edges`; `build_outline` orders them into lessons.
"""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.config import Config
from kata_core.planning.goals_store import goal_concepts
from kata_core.study.quizzes import requires_edges
from kata_core.trainer.course_gaps import gap_inputs
from kata_core.trainer.outline import OutlineConcept, OutlineLesson, build_outline


def plan_lessons(
    conn: psycopg.Connection[Any], user_id: int, goal_id: int, cfg: Config
) -> list[OutlineLesson]:
    """The lessons of the goal's concepts that `user_id` does not know, in outline order.

    A goal concept that is no longer visible to `user_id` is left out. Empty when every concept is
    known or the goal has none.
    """
    concept_ids = [concept.concept_id for concept in goal_concepts(conn, user_id, goal_id)]
    states, _, labels = gap_inputs(conn, user_id, cfg)
    visible = [cid for cid in concept_ids if str(cid) in states]
    topics = concept_topics(conn, visible)
    concepts = [
        OutlineConcept(
            id=str(cid),
            label=labels[str(cid)],
            topic_id=str(topics[cid]),
            state=states[str(cid)],
        )
        for cid in visible
    ]
    requires = [(edge.source, edge.target) for edge in requires_edges(conn)]
    return build_outline(concepts, requires)


def concept_topics(conn: psycopg.Connection[Any], concept_ids: list[int]) -> dict[int, int]:
    """The topic id of each concept id; a concept id that is not stored is absent from the map."""
    if not concept_ids:
        return {}
    rows = conn.execute(
        "SELECT id, topic_id FROM concepts WHERE id = ANY(%s::bigint[])", (concept_ids,)
    ).fetchall()
    return {int(cid): int(topic) for cid, topic in rows}
