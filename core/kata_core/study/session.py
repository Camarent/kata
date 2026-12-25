"""Study session planner (L7) and profile adaptation (L8).

Pure functions only: no database, no clock, no I/O, except `point_visible_to`, which reads one
point row. The caller loads the candidate points, the requires edges and the known states, and
passes `now` (timezone-aware UTC) in.
"""

from __future__ import annotations

import math
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, Literal

import psycopg

from kata_core.study.connections import STATE_RANK, Edge, KnownState
from kata_core.study.questions import choose_type

# A new point is judged on the requires concepts up to this many hops away.
MAX_REQUIRES_DEPTH = 6
# Only the last this many timed attempts feed the median seconds per item.
TIMED_WINDOW = 50
INTERVAL_BIAS_STEP = 0.05
INTERVAL_BIAS_RANGE = (0.5, 1.5)
TARGET_RETENTION_RANGE = (0.70, 0.85)
# A requires concept gates a new point when it is learning or known (any STATE_RANK state).
PREREQUISITE_OK_STATES = frozenset(STATE_RANK) | {"learning"}


@dataclass(frozen=True, slots=True)
class CandidatePoint:
    """One point the planner may pick.

    `priority` 0 is core; higher numbers are more detail, and core comes first. `state` is "new"
    (never answered) or "review" (answered; due when `next_review` is not after `now`).
    `retrievability` is the caller's current recall, read only for review points. `owner` None
    means shared; any other owner sees the point only as that user. `qtype` is carried through.
    """

    point_id: str
    concept: str
    priority: int
    qtype: str
    owner: str | None
    merged: bool
    reported: bool
    state: Literal["new", "review"]
    next_review: datetime | None
    retrievability: float


@dataclass(frozen=True, slots=True)
class StudyProfile:
    """The per-user study settings the planner and the adaptation read."""

    daily_cap: int
    daily_minutes: int
    seconds_per_item: float
    interval_bias: float
    target_retention: float
    notify: bool = False


def session_cap(profile: StudyProfile) -> int:
    """Items per session: the smaller of `daily_cap` and the minutes budget in items.

    Raises ValueError when `seconds_per_item` is not positive.
    """
    if profile.seconds_per_item <= 0:
        raise ValueError(f"seconds_per_item must be positive, got {profile.seconds_per_item!r}")
    by_minutes = math.floor(profile.daily_minutes * 60 / profile.seconds_per_item)
    return min(profile.daily_cap, by_minutes)


def plan_session(
    *,
    user_id: str,
    candidates: Sequence[CandidatePoint],
    requires: Sequence[Edge],
    known: Sequence[KnownState],
    profile: StudyProfile,
    now: datetime,
    retest_point_ids: Sequence[str] = (),
    retest_failed_qtypes: Mapping[str, str] | None = None,
) -> list[CandidatePoint]:
    """Return the points of one session, in the order to study them.

    Merged, reported and other users' private points are dropped. Due reviews and new points
    whose requires concepts are all learning or known are eligible; a not-yet-due review is not.
    Open misconception retests (`retest_point_ids`) go first, in the order given; they skip the
    due and requires checks, and they are not spaced. A retest whose point is in
    `retest_failed_qtypes` (point id to the type it failed on) takes the type `choose_type` gives,
    which differs from that type. The rest sort by core before detail, then
    new after due reviews, then lowest retrievability. Two items of one concept are not put side
    by side when another concept is available. The list is cut to `session_cap`.
    """
    retests = set(retest_point_ids)
    failed_qtypes = retest_failed_qtypes or {}
    prerequisites = prerequisite_map(requires)
    states = {item.concept: item.state for item in known}
    visible = [point for point in candidates if is_visible(point, user_id)]
    by_id = {point.point_id: point for point in visible}
    hooked = [
        _retest_point(by_id[point_id], failed_qtypes.get(point_id))
        for point_id in dict.fromkeys(retest_point_ids)
        if point_id in by_id
    ]
    eligible = [
        point
        for point in visible
        if point.point_id not in retests
        and _is_due_or_new(point, now)
        and (point.state == "review" or requires_ready(point.concept, prerequisites, states))
    ]
    eligible.sort(key=_plan_key)
    ordered = [*hooked, *_space_concepts(eligible)]
    return ordered[: session_cap(profile)]


def adapt_profile(
    profile: StudyProfile,
    timed_seconds: Sequence[float],
    interval_direction: int,
    retention_delta: float,
) -> StudyProfile:
    """Return the profile after one adaptation pass.

    `seconds_per_item` becomes the median of the last `TIMED_WINDOW` timed attempts; it stays
    as it is when there are none. `interval_direction` is -1, 0 or 1: it moves `interval_bias`
    by `INTERVAL_BIAS_STEP` per call. `retention_delta` moves `target_retention`. Both stay in
    their ranges. Raises ValueError for any other direction.
    """
    if interval_direction not in (-1, 0, 1):
        raise ValueError(f"interval_direction must be -1, 0 or 1, got {interval_direction!r}")
    recent = timed_seconds[-TIMED_WINDOW:]
    seconds = statistics.median(recent) if recent else profile.seconds_per_item
    bias = _clamp(
        profile.interval_bias + interval_direction * INTERVAL_BIAS_STEP, *INTERVAL_BIAS_RANGE
    )
    retention = _clamp(profile.target_retention + retention_delta, *TARGET_RETENTION_RANGE)
    return replace(
        profile,
        seconds_per_item=seconds,
        interval_bias=bias,
        target_retention=retention,
    )


def _retest_point(point: CandidatePoint, failed_qtype: str | None) -> CandidatePoint:
    """Return the retest with a question type other than the one it failed on, when known."""
    if failed_qtype is None:
        return point
    return replace(point, qtype=choose_type(point.qtype, (), failed_qtype).qtype)


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def is_visible(point: CandidatePoint, user_id: str) -> bool:
    """False for merged or reported points and for another user's private point."""
    if point.merged or point.reported:
        return False
    return point.owner is None or point.owner == user_id


def point_visible_to(conn: psycopg.Connection[Any], user_id: int, point_id: int) -> bool:
    """True when `user_id` may see point `point_id` under the rule of `is_visible`.

    A point that does not exist is not visible. A report counts as the caller's only when the
    caller filed it, the same as in `load_candidates`.
    """
    row = conn.execute(
        "SELECT p.owner_user_id, p.merged_into IS NOT NULL, "
        "EXISTS (SELECT 1 FROM study_reports r WHERE "
        "((r.entity = 'point' AND r.entity_id = p.id) "
        "OR (r.entity = 'concept' AND r.entity_id = p.concept_id)) "
        "AND r.status IN ('open', 'accepted') AND r.user_id = %s) "
        "FROM kg_points p WHERE p.id = %s",
        (user_id, point_id),
    ).fetchone()
    if row is None:
        return False
    owner, merged, reported = row
    point = CandidatePoint(
        point_id=str(point_id),
        concept="",
        priority=0,
        qtype="",
        owner=None if owner is None else str(owner),
        merged=bool(merged),
        reported=bool(reported),
        state="new",
        next_review=None,
        retrievability=0.0,
    )
    return is_visible(point, str(user_id))


def _is_due_or_new(point: CandidatePoint, now: datetime) -> bool:
    if point.state == "new":
        return True
    return point.next_review is not None and point.next_review <= now


def _plan_key(point: CandidatePoint) -> tuple[int, bool, float]:
    """Core first; within a tier, due reviews (lowest recall first) before new points."""
    if point.state == "new":
        return (point.priority, True, 0.0)
    return (point.priority, False, point.retrievability)


def prerequisite_map(requires: Sequence[Edge]) -> dict[str, list[str]]:
    """Map each concept to the concepts it requires directly (`source` requires `target`)."""
    prerequisites: dict[str, list[str]] = {}
    for edge in requires:
        if edge.kind == "requires":
            prerequisites.setdefault(edge.source, []).append(edge.target)
    return prerequisites


def requires_ready(
    concept: str, prerequisites: dict[str, list[str]], states: dict[str, str]
) -> bool:
    """True when every requires concept within MAX_REQUIRES_DEPTH hops is learning or known.

    `seen` stops a requires cycle from being walked again; the concept itself counts as seen.
    """
    seen = {concept}
    frontier = [concept]
    for _ in range(MAX_REQUIRES_DEPTH):
        next_frontier: list[str] = []
        for node in frontier:
            for target in prerequisites.get(node, ()):
                if target in seen:
                    continue
                seen.add(target)
                if states.get(target) not in PREREQUISITE_OK_STATES:
                    return False
                next_frontier.append(target)
        if not next_frontier:
            break
        frontier = next_frontier
    return True


def _space_concepts(points: Sequence[CandidatePoint]) -> list[CandidatePoint]:
    """Reorder so no two adjacent items share a concept while another concept is left."""
    remaining = list(points)
    spaced: list[CandidatePoint] = []
    while remaining:
        last_concept = spaced[-1].concept if spaced else None
        index = next((i for i, point in enumerate(remaining) if point.concept != last_concept), 0)
        spaced.append(remaining.pop(index))
    return spaced
