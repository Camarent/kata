"""Pure session planner and profile adaptation: fixed datetimes, no database, no clock."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from kata_core.study.connections import Edge, KnownState
from kata_core.study.session import (
    CandidatePoint,
    StudyProfile,
    adapt_profile,
    plan_session,
    session_cap,
)

NOW = datetime(2026, 3, 2, 8, 0, tzinfo=UTC)
ME = "me"
ROOM = 100  # a cap high enough that it never cuts the plan


def profile(
    *,
    daily_cap: int = ROOM,
    daily_minutes: int = 1000,
    seconds_per_item: float = 60.0,
    interval_bias: float = 1.0,
    target_retention: float = 0.80,
) -> StudyProfile:
    return StudyProfile(
        daily_cap=daily_cap,
        daily_minutes=daily_minutes,
        seconds_per_item=seconds_per_item,
        interval_bias=interval_bias,
        target_retention=target_retention,
    )


def new_point(
    point_id: str,
    concept: str,
    priority: int = 1,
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


def due_point(
    point_id: str, concept: str, retrievability: float, priority: int = 1
) -> CandidatePoint:
    return CandidatePoint(
        point_id=point_id,
        concept=concept,
        priority=priority,
        qtype="quiz",
        owner=None,
        merged=False,
        reported=False,
        state="review",
        next_review=NOW - timedelta(days=1),
        retrievability=retrievability,
    )


def plan(
    candidates: list[CandidatePoint],
    *,
    requires: list[Edge] | None = None,
    known: list[KnownState] | None = None,
    study: StudyProfile | None = None,
    retests: list[str] | None = None,
) -> list[str]:
    result = plan_session(
        user_id=ME,
        candidates=candidates,
        requires=requires or [],
        known=known or [],
        profile=study or profile(),
        now=NOW,
        retest_point_ids=retests or [],
    )
    return [point.point_id for point in result]


def requires(source: str, target: str) -> Edge:
    return Edge(source=source, target=target, kind="requires")


def state(concept: str, value: str) -> KnownState:
    return KnownState(concept=concept, state=value, confidence=0.9)


def test_core_point_comes_before_detail_point() -> None:
    candidates = [new_point("detail", "A", priority=2), new_point("core", "B", priority=0)]

    assert plan(candidates) == ["core", "detail"]


def test_due_review_with_lowest_retrievability_comes_first() -> None:
    candidates = [due_point("sure", "A", 0.9), due_point("shaky", "B", 0.4)]

    assert plan(candidates) == ["shaky", "sure"]


def test_review_not_yet_due_is_left_out() -> None:
    later = CandidatePoint(
        point_id="later",
        concept="A",
        priority=1,
        qtype="quiz",
        owner=None,
        merged=False,
        reported=False,
        state="review",
        next_review=NOW + timedelta(days=1),
        retrievability=0.5,
    )

    assert plan([later]) == []


def test_new_point_waits_until_its_requires_concept_is_known_or_learning() -> None:
    candidates = [new_point("p", "A")]
    edges = [requires("A", "B")]

    assert plan(candidates, requires=edges) == []
    assert plan(candidates, requires=edges, known=[state("B", "learning")]) == ["p"]
    assert plan(candidates, requires=edges, known=[state("B", "built")]) == ["p"]


def test_new_point_needs_transitive_requires_concepts_too() -> None:
    candidates = [new_point("p", "A")]
    edges = [requires("A", "B"), requires("B", "C")]

    assert plan(candidates, requires=edges, known=[state("B", "built")]) == []
    assert plan(
        candidates, requires=edges, known=[state("B", "built"), state("C", "learning")]
    ) == ["p"]


def chain(length: int) -> list[Edge]:
    """Concepts C0 requires C1 requires ... requires C<length>."""
    return [requires(f"C{i}", f"C{i + 1}") for i in range(length)]


def known_all_but(last_hop: int, length: int) -> list[KnownState]:
    return [state(f"C{i}", "built") for i in range(1, length + 1) if i != last_hop]


@pytest.mark.parametrize(
    ("unknown_hop", "included"),
    [
        pytest.param(6, False, id="sixth-hop-unknown-blocks"),
        pytest.param(7, True, id="seventh-hop-is-not-followed"),
    ],
)
def test_requires_walk_stops_at_depth_six(unknown_hop: int, included: bool) -> None:
    candidates = [new_point("p", "C0")]
    known = known_all_but(unknown_hop, 7)

    assert (plan(candidates, requires=chain(7), known=known) == ["p"]) is included


def test_requires_cycle_does_not_loop_and_still_judges_the_cycle_members() -> None:
    candidates = [new_point("p", "A")]
    cycle = [requires("A", "B"), requires("B", "A")]

    assert plan(candidates, requires=cycle, known=[state("B", "learning")]) == ["p"]
    assert plan(candidates, requires=cycle, known=[state("B", "built")]) == ["p"]
    walked = [requires("A", "B"), requires("B", "C"), requires("C", "B")]
    assert plan(candidates, requires=walked, known=[state("C", "learning")]) == []


def test_same_concept_is_not_put_side_by_side_when_another_is_available() -> None:
    candidates = [
        new_point("a1", "A", priority=0),
        new_point("a2", "A", priority=0),
        new_point("b1", "B", priority=0),
    ]

    assert plan(candidates) == ["a1", "b1", "a2"]


def test_same_concept_may_repeat_when_nothing_else_is_left() -> None:
    candidates = [new_point("a1", "A"), new_point("a2", "A")]

    assert plan(candidates) == ["a1", "a2"]


@pytest.mark.parametrize(
    ("study", "expected"),
    [
        pytest.param(
            profile(daily_cap=10, daily_minutes=1, seconds_per_item=20), 3, id="minutes-bind"
        ),
        pytest.param(
            profile(daily_cap=2, daily_minutes=60, seconds_per_item=20), 2, id="cap-binds"
        ),
        pytest.param(
            profile(daily_cap=10, daily_minutes=1, seconds_per_item=25), 2, id="floor-of-fraction"
        ),
    ],
)
def test_session_cap_is_the_smaller_of_cap_and_minutes_in_items(
    study: StudyProfile, expected: int
) -> None:
    assert session_cap(study) == expected


def test_plan_is_cut_to_session_cap() -> None:
    candidates = [new_point(f"p{i}", f"C{i}") for i in range(5)]

    assert plan(candidates, study=profile(daily_cap=3)) == ["p0", "p1", "p2"]


def test_session_cap_rejects_non_positive_seconds_per_item() -> None:
    with pytest.raises(ValueError, match="seconds_per_item"):
        session_cap(profile(seconds_per_item=0))


def test_merged_reported_and_other_users_private_points_are_excluded() -> None:
    candidates = [
        new_point("merged", "A", merged=True),
        new_point("reported", "B", reported=True),
        new_point("theirs", "C", owner="someone-else"),
        new_point("shared", "D"),
        new_point("mine", "E", owner=ME),
    ]

    assert plan(candidates) == ["shared", "mine"]


def test_misconception_retest_is_placed_first() -> None:
    candidates = [new_point("core", "A", priority=0), new_point("retest", "B", priority=2)]

    assert plan(candidates, retests=["retest"]) == ["retest", "core"]


def test_excluded_retest_is_not_placed_first() -> None:
    candidates = [new_point("core", "A", priority=0), new_point("retest", "B", merged=True)]

    assert plan(candidates, retests=["retest"]) == ["core"]


def test_retests_lead_in_given_order_even_when_they_share_a_concept() -> None:
    candidates = [
        new_point("core", "B", priority=0),
        new_point("r1", "A", priority=2),
        new_point("r2", "A", priority=2),
    ]

    assert plan(candidates, retests=["r1", "r2"]) == ["r1", "r2", "core"]


def test_retests_follow_given_order_not_candidate_order() -> None:
    candidates = [
        new_point("r1", "A", priority=2),
        new_point("r2", "B", priority=2),
        new_point("core", "C", priority=0),
    ]

    assert plan(candidates, retests=["r2", "r1"]) == ["r2", "r1", "core"]


def test_retest_skips_due_and_requires_checks() -> None:
    unready = new_point("retest", "B")
    candidates = [new_point("core", "A", priority=0), unready]

    assert plan(candidates, requires=[requires("B", "Z")], retests=["retest"]) == [
        "retest",
        "core",
    ]


def test_adapt_seconds_per_item_is_median_of_last_fifty_timed_attempts() -> None:
    timed = [1000.0] * 10 + [float(v) for v in range(10, 60)]

    adapted = adapt_profile(profile(), timed, interval_direction=0, retention_delta=0.0)

    assert adapted.seconds_per_item == pytest.approx(34.5)


def test_adapt_seconds_per_item_is_median_of_short_history() -> None:
    adapted = adapt_profile(profile(), [5.0, 9.0, 7.0], interval_direction=0, retention_delta=0.0)

    assert adapted.seconds_per_item == pytest.approx(7.0)


def test_adapt_keeps_seconds_per_item_when_no_timed_attempts() -> None:
    adapted = adapt_profile(
        profile(seconds_per_item=42.0), [], interval_direction=0, retention_delta=0.0
    )

    assert adapted.seconds_per_item == pytest.approx(42.0)


def test_interval_bias_moves_point_zero_five_per_call() -> None:
    up = adapt_profile(profile(interval_bias=1.0), [], interval_direction=1, retention_delta=0.0)
    down = adapt_profile(profile(interval_bias=1.0), [], interval_direction=-1, retention_delta=0.0)

    assert up.interval_bias == pytest.approx(1.05)
    assert down.interval_bias == pytest.approx(0.95)


def test_interval_bias_stays_in_range() -> None:
    high = adapt_profile(profile(interval_bias=1.48), [], interval_direction=1, retention_delta=0.0)
    low = adapt_profile(profile(interval_bias=0.52), [], interval_direction=-1, retention_delta=0.0)

    assert high.interval_bias == pytest.approx(1.5)
    assert low.interval_bias == pytest.approx(0.5)


def test_target_retention_stays_in_range() -> None:
    high = adapt_profile(
        profile(target_retention=0.84), [], interval_direction=0, retention_delta=0.05
    )
    low = adapt_profile(
        profile(target_retention=0.71), [], interval_direction=0, retention_delta=-0.05
    )

    assert high.target_retention == pytest.approx(0.85)
    assert low.target_retention == pytest.approx(0.70)


def test_adapt_rejects_direction_other_than_minus_one_zero_or_one() -> None:
    with pytest.raises(ValueError, match="interval_direction"):
        adapt_profile(profile(), [], interval_direction=2, retention_delta=0.0)
