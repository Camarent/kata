"""Daily planner: the three lowest-recall due points, one new core goal point, one cold test.

When those give nothing and the user has a goal, one fallback point: a new goal point, else a review
point of a goal. `plan_next_step` names the next thing to read when the day is empty.

Pure functions only: no database, no clock, no I/O. The caller loads the candidate points, the
goal concepts, the requires edges and the known states, and passes `now` (timezone-aware UTC).
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from kata_core.study.connections import Edge, KnownState
from kata_core.study.known import KNOWN_STATE
from kata_core.study.session import (
    CandidatePoint,
    is_visible,
    prerequisite_map,
    requires_ready,
)

# How many due or near-due review points one day holds.
DUE_LIMIT = 3
# A review point due within this window counts as near-due.
NEAR_DUE_WINDOW = timedelta(days=1)
# Core is priority 0, the same rule the session planner uses.
CORE_PRIORITY = 0

# A requires concept gates a goal point when it is learning or known (the known-state names).
GATE_OK_STATES: frozenset[str] = frozenset({"learning", KNOWN_STATE})

NextStepKind = Literal["read", "add_source", "lesson"]


@dataclass(frozen=True, slots=True)
class NextStep:
    """The next thing to do when the day is empty. `concept_id` and `concept_name` are None
    for `add_source`, when no goal has a concept yet. For `lesson`, `course_id`, `lesson_id` and
    `lesson_title` name the lesson of the path; the concept fields stay None."""

    kind: NextStepKind
    goal_name: str
    concept_id: int | None
    concept_name: str | None
    course_id: int | None = None
    lesson_id: int | None = None
    lesson_title: str | None = None


def plan_daily(
    *,
    user_id: str,
    candidates: Sequence[CandidatePoint],
    goal_concepts: Collection[str],
    requires: Sequence[Edge],
    known: Sequence[KnownState],
    now: datetime,
    cold_test: CandidatePoint | None = None,
    answered_point_ids: Collection[str] = (),
) -> list[CandidatePoint]:
    """Return the points of one day: due reviews, then one new core point, then the cold test.

    Due reviews are the visible review points due or near-due (next review within
    `NEAR_DUE_WINDOW` of `now`); the `DUE_LIMIT` with the lowest retrievability win. The new
    point is the first visible core point in an active goal concept whose requires concepts are
    all learning or known; at most one is returned. `cold_test` is appended last, unchanged.
    When all three give nothing and `goal_concepts` is not empty, the day holds one fallback point
    (see `_fallback_point`). `answered_point_ids` are the points the user answered today.
    Merged, reported and other users' private points are dropped, as in `plan_session`.
    """
    visible = [point for point in candidates if is_visible(point, user_id)]
    due = sorted(
        (point for point in visible if _is_due_or_near(point, now)),
        key=lambda point: point.retrievability,
    )[:DUE_LIMIT]
    new_core = _new_core_point(visible, goal_concepts, requires, known)
    plan = [*due, *([new_core] if new_core else [])]
    if cold_test is not None:
        plan.append(cold_test)
    if not plan and goal_concepts:
        fallback = _fallback_point(visible, goal_concepts, answered_point_ids)
        if fallback is not None:
            plan.append(fallback)
    return plan


def plan_next_step(
    *,
    goals: Sequence[tuple[str, Sequence[int]]],
    labels: Mapping[int, str],
    requires: Sequence[Edge],
    known: Sequence[KnownState],
) -> NextStep | None:
    """Name the next concept to read, from goals given as (goal name, concept ids).

    None when there is no goal. When no goal has a concept, `add_source`, named after the first
    goal. Otherwise the lowest-id concept that is not known and has its requires concepts learning
    or known; else the lowest-id concept not known; else the lowest-id concept. The goal is the
    first one that covers the concept.
    """
    if not goals:
        return None
    goal_of: dict[int, str] = {}
    for goal_name, concept_ids in goals:
        for concept_id in concept_ids:
            goal_of.setdefault(concept_id, goal_name)
    if not goal_of:
        return NextStep(
            kind="add_source", goal_name=goals[0][0], concept_id=None, concept_name=None
        )
    concept_ids = sorted(goal_of)
    prerequisites = prerequisite_map(requires)
    states = {item.concept: item.state for item in known}
    not_known = [cid for cid in concept_ids if states.get(str(cid)) != KNOWN_STATE]
    ready = [
        cid for cid in not_known if requires_ready(str(cid), prerequisites, states, GATE_OK_STATES)
    ]
    concept_id = (ready or not_known or concept_ids)[0]
    return NextStep(
        kind="read",
        goal_name=goal_of[concept_id],
        concept_id=concept_id,
        concept_name=labels.get(concept_id, ""),
    )


def _is_due_or_near(point: CandidatePoint, now: datetime) -> bool:
    if point.state != "review" or point.next_review is None:
        return False
    return point.next_review <= now + NEAR_DUE_WINDOW


def _new_core_point(
    visible: Sequence[CandidatePoint],
    goal_concepts: Collection[str],
    requires: Sequence[Edge],
    known: Sequence[KnownState],
) -> CandidatePoint | None:
    prerequisites = prerequisite_map(requires)
    states = {item.concept: item.state for item in known}
    for point in visible:
        if point.state != "new" or point.priority != CORE_PRIORITY:
            continue
        if point.concept not in goal_concepts:
            continue
        if requires_ready(point.concept, prerequisites, states):
            return point
    return None


def _fallback_point(
    visible: Sequence[CandidatePoint],
    goal_concepts: Collection[str],
    answered_point_ids: Collection[str],
) -> CandidatePoint | None:
    """The visible new point of a goal concept with the lowest priority number (requires ignored),
    else the visible review point of a goal concept with the lowest retrievability. Points the
    user answered today are never the fallback."""
    open_in_goal = [
        point
        for point in visible
        if point.concept in goal_concepts and point.point_id not in answered_point_ids
    ]
    new_points = [point for point in open_in_goal if point.state == "new"]
    if new_points:
        return min(new_points, key=lambda point: point.priority)
    review_points = [point for point in open_in_goal if point.state == "review"]
    if review_points:
        return min(review_points, key=lambda point: point.retrievability)
    return None
