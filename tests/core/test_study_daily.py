"""Pure daily planner: fixed datetimes, no database, no clock."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from kata_core.study.connections import Edge, KnownState
from kata_core.study.daily import plan_daily
from kata_core.study.session import CandidatePoint

NOW = datetime(2026, 3, 2, 8, 0, tzinfo=UTC)
ME = "me"
GOAL = frozenset({"goal-concept"})


def new_point(
    point_id: str,
    concept: str,
    priority: int = 0,
    *,
    owner: str | None = None,
    merged: bool = False,
    reported: bool = False,
) -> CandidatePoint:
    return CandidatePoint(
        point_id=point_id,
        concept=concept,
        priority=priority,
        qtype="quiz",
        owner=owner,
        merged=merged,
        reported=reported,
        state="new",
        next_review=None,
        retrievability=0.0,
    )


def review_point(
    point_id: str,
    retrievability: float,
    *,
    next_review: datetime | None = None,
    concept: str = "review-concept",
) -> CandidatePoint:
    return CandidatePoint(
        point_id=point_id,
        concept=concept,
        priority=1,
        qtype="quiz",
        owner=None,
        merged=False,
        reported=False,
        state="review",
        next_review=next_review or NOW - timedelta(days=1),
        retrievability=retrievability,
    )


def requires(source: str, target: str) -> Edge:
    return Edge(source=source, target=target, kind="requires")


def state(concept: str, value: str) -> KnownState:
    return KnownState(concept=concept, state=value, confidence=0.9)


def plan(
    candidates: list[CandidatePoint],
    *,
    goal: frozenset[str] = GOAL,
    edges: list[Edge] | None = None,
    known: list[KnownState] | None = None,
    cold_test: CandidatePoint | None = None,
) -> list[str]:
    result = plan_daily(
        user_id=ME,
        candidates=candidates,
        goal_concepts=goal,
        requires=edges or [],
        known=known or [],
        now=NOW,
        cold_test=cold_test,
    )
    return [point.point_id for point in result]


def test_three_lowest_retrievability_points_win() -> None:
    candidates = [
        review_point("r90", 0.90),
        review_point("r20", 0.20),
        review_point("r50", 0.50),
        review_point("r10", 0.10),
        review_point("r70", 0.70),
    ]

    assert plan(candidates, goal=frozenset()) == ["r10", "r20", "r50"]


def test_near_due_review_counts_and_far_review_does_not() -> None:
    candidates = [
        review_point("near", 0.30, next_review=NOW + timedelta(hours=12)),
        review_point("far", 0.10, next_review=NOW + timedelta(days=3)),
    ]

    assert plan(candidates, goal=frozenset()) == ["near"]


def test_fewer_than_three_due_gives_fewer_items() -> None:
    candidates = [review_point("a", 0.40), review_point("b", 0.60)]

    assert plan(candidates, goal=frozenset()) == ["a", "b"]


def test_new_point_must_be_core_to_be_picked() -> None:
    candidates = [new_point("detail", "goal-concept", priority=2)]

    assert plan(candidates) == []


def test_core_point_outside_every_goal_is_not_picked() -> None:
    candidates = [new_point("core", "other-concept")]

    assert plan(candidates) == []


def test_core_point_in_a_goal_is_picked() -> None:
    candidates = [new_point("core", "goal-concept")]

    assert plan(candidates) == ["core"]


def test_no_goal_gives_no_new_point() -> None:
    candidates = [new_point("core", "goal-concept"), review_point("due", 0.20)]

    assert plan(candidates, goal=frozenset()) == ["due"]


def test_new_point_with_unmet_prerequisite_is_skipped() -> None:
    candidates = [new_point("core", "goal-concept")]
    edges = [requires("goal-concept", "base")]

    assert plan(candidates, edges=edges, known=[state("base", "not-started")]) == []


def test_new_point_with_learning_prerequisite_is_picked() -> None:
    candidates = [new_point("core", "goal-concept")]
    edges = [requires("goal-concept", "base")]

    assert plan(candidates, edges=edges, known=[state("base", "learning")]) == ["core"]


def test_cold_test_is_appended_last_and_unchanged() -> None:
    cold = review_point("cold", 0.05, concept="cold-concept")
    candidates = [review_point("due", 0.40), new_point("core", "goal-concept")]

    result = plan_daily(
        user_id=ME,
        candidates=candidates,
        goal_concepts=GOAL,
        requires=[],
        known=[],
        now=NOW,
        cold_test=cold,
    )

    assert [point.point_id for point in result] == ["due", "core", "cold"]
    assert result[-1] is cold
    assert isinstance(result[-1], CandidatePoint)


def test_reported_merged_and_private_points_are_excluded() -> None:
    candidates = [
        new_point("reported", "goal-concept", reported=True),
        new_point("merged", "goal-concept", merged=True),
        new_point("theirs", "goal-concept", owner="someone-else"),
        review_point("due", 0.20),
    ]

    assert plan(candidates) == ["due"]
