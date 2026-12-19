"""Pure scheduler (L4, L5): fixed datetimes, no database, no clock, no network."""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from kata_core.study.scheduler import (
    Attempt,
    PointState,
    Verdict,
    next_interval_days,
    replay,
    retrievability,
    update_state,
)

START = datetime(2026, 3, 2, 8, 0, tzinfo=UTC)
SCHEDULER_PATH = (
    Path(__file__).resolve().parents[2] / "core" / "kata_core" / "study" / "scheduler.py"
)


def interval_days(state: PointState) -> float:
    return (state.next_review - state.last_seen) / timedelta(days=1)


def review_after(state: PointState, days: float, verdict: Verdict) -> PointState:
    """Answer `verdict` at the moment the state is due after `days` from its last review."""
    reviewed = update_state(state, verdict, state.last_seen + timedelta(days=days))
    assert reviewed is not None
    return reviewed


def test_interval_grows_after_good_answers() -> None:
    first = update_state(None, "correct", START)
    assert first is not None
    second = review_after(first, interval_days(first), "correct")
    assert second is not None
    third = review_after(second, interval_days(second), "correct")
    assert third is not None

    assert interval_days(second) > interval_days(first)
    assert interval_days(third) > interval_days(second)


def test_wrong_answer_resets_interval_and_counts_a_lapse() -> None:
    state = update_state(None, "correct", START)
    assert state is not None
    for _ in range(3):
        state = review_after(state, interval_days(state), "correct")
        assert state is not None
    before_lapse = interval_days(state)

    lapsed = review_after(state, interval_days(state), "wrong")

    assert lapsed is not None
    assert lapsed.lapses == state.lapses + 1
    assert interval_days(lapsed) < before_lapse


def test_higher_target_retention_gives_shorter_interval() -> None:
    stability = 10.0

    low_target = next_interval_days(stability, 0.70)
    high_target = next_interval_days(stability, 0.85)

    assert high_target < low_target


def test_target_retention_moves_next_review_of_a_state() -> None:
    at_70 = update_state(None, "correct", START, target_retention=0.70)
    at_85 = update_state(None, "correct", START, target_retention=0.85)
    assert at_70 is not None and at_85 is not None

    assert at_85.next_review < at_70.next_review


def test_interval_is_the_point_where_recall_reaches_the_target() -> None:
    stability = 4.0
    target = 0.80

    interval = next_interval_days(stability, target)

    assert retrievability(stability, interval) == pytest.approx(target)


def test_retrievability_is_one_now_and_half_at_nine_stabilities() -> None:
    assert retrievability(5.0, 0.0) == pytest.approx(1.0)
    assert retrievability(5.0, 45.0) == pytest.approx(0.5)


def test_partial_answer_is_hard_and_grows_less_than_good() -> None:
    good_start = update_state(None, "correct", START)
    assert good_start is not None
    later = START + timedelta(days=interval_days(good_start))

    hard = update_state(good_start, "partial", later)
    good = update_state(good_start, "correct", later)

    assert hard is not None and good is not None
    assert hard.reps == good_start.reps + 1
    assert hard.lapses == good_start.lapses
    assert hard.stability < good.stability


def test_skipped_changes_nothing() -> None:
    state = update_state(None, "correct", START)

    assert update_state(state, "skipped", START + timedelta(days=3)) == state
    assert update_state(None, "skipped", START) is None


def test_difficulty_stays_between_one_and_ten() -> None:
    state = update_state(None, "wrong", START)
    assert state is not None
    for _ in range(30):
        state = review_after(state, 1.0, "wrong")
        assert state is not None
    assert state.difficulty == pytest.approx(10.0)

    easy = update_state(None, "correct", START)
    assert easy is not None
    for _ in range(30):
        easy = review_after(easy, 1.0, "correct")
        assert easy is not None
    assert easy.difficulty == pytest.approx(1.0)


def test_replay_equals_incremental_updates() -> None:
    attempts = [
        Attempt(verdict="correct", at=START),
        Attempt(verdict="partial", at=START + timedelta(days=2)),
        Attempt(verdict="skipped", at=START + timedelta(days=4)),
        Attempt(verdict="correct", at=START + timedelta(days=9)),
        Attempt(verdict="wrong", at=START + timedelta(days=12)),
    ]
    incremental: PointState | None = None
    for attempt in attempts:
        incremental = update_state(incremental, attempt.verdict, attempt.at)

    assert replay(attempts) == incremental
    assert replay([]) is None


def test_replay_rejects_attempts_out_of_time_order() -> None:
    attempts = [
        Attempt(verdict="correct", at=START + timedelta(days=5)),
        Attempt(verdict="correct", at=START),
    ]

    with pytest.raises(ValueError, match="time order"):
        replay(attempts)


def test_replay_rejects_an_early_skipped_attempt() -> None:
    attempts = [
        Attempt(verdict="correct", at=START + timedelta(days=5)),
        Attempt(verdict="skipped", at=START),
    ]

    with pytest.raises(ValueError, match="time order"):
        replay(attempts)


def test_scheduler_module_reads_no_clock() -> None:
    source = SCHEDULER_PATH.read_text(encoding="utf-8")

    assert re.search(r"\b(time\.|datetime\.now|datetime\.utcnow|\.now\()", source) is None
