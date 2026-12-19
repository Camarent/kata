"""Daily planner: the three lowest-recall due points, one new core goal point, one cold test.

Pure functions only: no database, no clock, no I/O. The caller loads the candidate points, the
goal concepts, the requires edges and the known states, and passes `now` (timezone-aware UTC).
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from datetime import datetime, timedelta

from kata_core.study.connections import Edge, KnownState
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


def plan_daily(
    *,
    user_id: str,
    candidates: Sequence[CandidatePoint],
    goal_concepts: Collection[str],
    requires: Sequence[Edge],
    known: Sequence[KnownState],
    now: datetime,
    cold_test: CandidatePoint | None = None,
) -> list[CandidatePoint]:
    """Return the points of one day: due reviews, then one new core point, then the cold test.

    Due reviews are the visible review points due or near-due (next review within
    `NEAR_DUE_WINDOW` of `now`); the `DUE_LIMIT` with the lowest retrievability win. The new
    point is the first visible core point in an active goal concept whose requires concepts are
    all learning or known; at most one is returned. `cold_test` is appended last, unchanged.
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
    return plan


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
