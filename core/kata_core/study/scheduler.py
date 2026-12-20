"""Personal scheduler (L4, L5): FSRS-style stability and difficulty per user and point.

Pure code. No clock is read here: every function takes `now` (timezone-aware UTC) as an argument.
Verdict to rating: correct is Good, partial is Hard, wrong is Again, skipped changes nothing.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

Verdict = Literal["correct", "partial", "wrong", "skipped"]

RATING_AGAIN = 1
RATING_HARD = 2
RATING_GOOD = 3

VERDICT_RATING: dict[str, int] = {
    "wrong": RATING_AGAIN,
    "partial": RATING_HARD,
    "correct": RATING_GOOD,
}

DEFAULT_TARGET_RETENTION = 0.85
DIFFICULTY_MIN = 1.0
DIFFICULTY_MAX = 10.0
ONE_DAY = timedelta(days=1)

# Forgetting curve of L4: R(t) = (1 + t / (FSRS_FACTOR * S)) ** -1.
FSRS_FACTOR = 9.0
# FSRS-4.5 recall growth term uses (DIFFICULTY_GROWTH_OFFSET - D).
DIFFICULTY_GROWTH_OFFSET = 11.0

# FSRS-4.5 default weights w0..w15, published with the FSRS-4.5 description. Named so the
# formulas below read as the published ones.
W_INITIAL_STABILITY_AGAIN = 0.5701
W_INITIAL_STABILITY_HARD = 1.4436
W_INITIAL_STABILITY_GOOD = 4.1386
W_INITIAL_DIFFICULTY_BASE = 5.1443
W_INITIAL_DIFFICULTY_DECAY = 1.2006
W_DIFFICULTY_STEP = 0.8627
W_DIFFICULTY_REVERSION = 0.0362
W_RECALL_STABILITY_GAIN = 1.629
W_RECALL_STABILITY_DIFFICULTY_DECAY = 0.1342
W_RECALL_STABILITY_RETRIEVABILITY = 1.0166
W_FORGET_STABILITY_BASE = 2.1174
W_FORGET_STABILITY_DIFFICULTY_DECAY = 0.0839
W_FORGET_STABILITY_STABILITY_DECAY = 0.3204
W_FORGET_STABILITY_RETRIEVABILITY = 1.4676
W_HARD_PENALTY = 0.2238


@dataclass(frozen=True, slots=True)
class PointState:
    """Scheduler state of one user and point. A cache: `replay` rebuilds it from attempts."""

    stability: float
    difficulty: float
    reps: int
    lapses: int
    last_seen: datetime
    next_review: datetime


@dataclass(frozen=True, slots=True)
class Attempt:
    """One scored attempt: the verdict and when it happened."""

    verdict: Verdict
    at: datetime


def _clamp_difficulty(difficulty: float) -> float:
    return min(DIFFICULTY_MAX, max(DIFFICULTY_MIN, difficulty))


def _initial_stability(rating: int) -> float:
    return (
        W_INITIAL_STABILITY_AGAIN,
        W_INITIAL_STABILITY_HARD,
        W_INITIAL_STABILITY_GOOD,
    )[rating - 1]


def _initial_difficulty(rating: int) -> float:
    return _clamp_difficulty(
        W_INITIAL_DIFFICULTY_BASE - math.exp(W_INITIAL_DIFFICULTY_DECAY * (rating - 1)) + 1
    )


def _next_difficulty(difficulty: float, rating: int) -> float:
    # Mean reversion towards the initial difficulty of a Good answer.
    step = difficulty - W_DIFFICULTY_STEP * (rating - RATING_GOOD)
    reverted = (
        W_DIFFICULTY_REVERSION * _initial_difficulty(RATING_GOOD)
        + (1 - W_DIFFICULTY_REVERSION) * step
    )
    return _clamp_difficulty(reverted)


def retrievability(stability: float, elapsed_days: float) -> float:
    """Chance of recall after `elapsed_days` at `stability` (power forgetting curve, L4)."""
    return (1 + elapsed_days / (FSRS_FACTOR * stability)) ** -1


def next_interval_days(stability: float, target_retention: float) -> float:
    """Days until recall falls to `target_retention` (L4). A higher target gives a shorter interval."""
    return FSRS_FACTOR * stability * (1 / target_retention - 1)


def _recall_stability(stability: float, difficulty: float, retrieval: float, rating: int) -> float:
    hard_penalty = W_HARD_PENALTY if rating == RATING_HARD else 1.0
    growth: float = (
        math.exp(W_RECALL_STABILITY_GAIN)
        * (DIFFICULTY_GROWTH_OFFSET - difficulty)
        * stability**-W_RECALL_STABILITY_DIFFICULTY_DECAY
        * (math.exp(W_RECALL_STABILITY_RETRIEVABILITY * (1 - retrieval)) - 1)
        * hard_penalty
    )
    return stability * (1 + growth)


def _forget_stability(stability: float, difficulty: float, retrieval: float) -> float:
    lapsed: float = (
        W_FORGET_STABILITY_BASE
        * difficulty**-W_FORGET_STABILITY_DIFFICULTY_DECAY
        * ((stability + 1) ** W_FORGET_STABILITY_STABILITY_DECAY - 1)
        * math.exp(W_FORGET_STABILITY_RETRIEVABILITY * (1 - retrieval))
    )
    return min(lapsed, stability)


def update_state(
    state: PointState | None,
    verdict: Verdict,
    now: datetime,
    target_retention: float = DEFAULT_TARGET_RETENTION,
) -> PointState | None:
    """Return the state after one attempt at `now`.

    `state` is None for a point never seen. A skipped verdict returns `state` unchanged.
    Raises ValueError when `now` is earlier than `state.last_seen`.
    """
    if state is not None and now < state.last_seen:
        raise ValueError("attempt is earlier than the last review; attempts must be in time order")
    if verdict == "skipped":
        return state
    rating = VERDICT_RATING[verdict]
    if state is None:
        stability = _initial_stability(rating)
        difficulty = _initial_difficulty(rating)
        reps = 1
        lapses = 1 if rating == RATING_AGAIN else 0
    else:
        elapsed_days = (now - state.last_seen) / ONE_DAY
        retrieval = retrievability(state.stability, elapsed_days)
        if rating == RATING_AGAIN:
            stability = _forget_stability(state.stability, state.difficulty, retrieval)
        else:
            stability = _recall_stability(state.stability, state.difficulty, retrieval, rating)
        difficulty = _next_difficulty(state.difficulty, rating)
        reps = state.reps + 1
        lapses = state.lapses + (1 if rating == RATING_AGAIN else 0)
    interval = next_interval_days(stability, target_retention)
    return PointState(
        stability=stability,
        difficulty=difficulty,
        reps=reps,
        lapses=lapses,
        last_seen=now,
        next_review=now + timedelta(days=interval),
    )


def replay(
    attempts: Iterable[Attempt],
    target_retention: float = DEFAULT_TARGET_RETENTION,
) -> PointState | None:
    """Rebuild the state from attempts given in time order. Equals the incremental updates.

    Raises ValueError when an attempt is earlier than the one before it.
    """
    state: PointState | None = None
    for attempt in attempts:
        state = update_state(state, attempt.verdict, attempt.at, target_retention)
    return state
