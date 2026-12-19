"""Daily session store (task-6): the items of the caller's day and one graded answer per item.

`daily_items` loads the candidates, the goal concepts, the requires edges and the known states,
takes the open cold test from `pick_cold_test` and plans the day with `plan_daily`. The cold test's
point is the caller's visible point of the cold concept with the lowest id. `answer_daily_item`
grades one item of that plan: a cold item through `record_cold_test_answer` (exact check, verdict
correct or wrong), any other item through `grade_recall` in mode `daily`. An item with a daily or
cold attempt, or a queued grade ask, written since the start of the UTC day is refused as already
answered. The answer holds a transaction-scoped advisory lock on the item, so two concurrent
answers of one item cannot both pass the check.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, time
from typing import Any, Final, Literal

import psycopg

from kata_core.config import STUDY_SECTION, process_config
from kata_core.study.asks import GRADE, STUDY_ASK_KIND
from kata_core.study.cold_tests import (
    COLD_TEST_MODE,
    ColdTest,
    pick_cold_test,
    record_cold_test_answer,
)
from kata_core.study.daily import plan_daily
from kata_core.study.goals import list_goals
from kata_core.study.grading import GRADER_EXACT, GradeResult, grade_recall, is_exact_answer
from kata_core.study.scheduler import Verdict
from kata_core.study.quizzes import known_states, load_candidates, requires_edges
from kata_core.study.session import CandidatePoint, is_visible

DAILY_MODE = "daily"
# Advisory lock key of one item: `DAILY_LOCK_KEY_PREFIX` + "user_id:point_id", seeded by DAILY_LOCK_SEED.
DAILY_LOCK_KEY_PREFIX = "study_daily_item:"
DAILY_LOCK_SEED = 0
MIDNIGHT = time.min
KIND_COLD: Final = "cold"
KIND_REVIEW: Final = "review"
KIND_NEW: Final = "new"
DailyKind = Literal["review", "new", "cold"]
# [study].cold_test_interval_days: the gap between cold tests; the default when the config lacks it.
COLD_INTERVAL_KEY = "cold_test_interval_days"
DEFAULT_COLD_INTERVAL_DAYS = 30


class DailyError(Exception):
    """Base of the daily session's refusals; the route maps each subclass to one status."""


class DailyItemNotFound(DailyError):
    """The point is not an item of the caller's day, or belongs to another user's day."""


class DailyItemAlreadyAnswered(DailyError):
    """The item already has a daily or cold attempt written today; a second answer is refused."""


@dataclass(frozen=True, slots=True)
class DailyItem:
    """One item of the day: a point, why it is there (`kind`) and the question asked."""

    point_id: int
    concept_id: int
    kind: DailyKind
    qtype: str
    question_text: str


@dataclass(frozen=True, slots=True)
class _Plan:
    items: tuple[DailyItem, ...]
    cold_test: ColdTest | None


def daily_items(conn: psycopg.Connection[Any], user_id: int, now: datetime) -> list[DailyItem]:
    """The items of `user_id`'s day at `now` (timezone-aware UTC), in plan order."""
    return list(_plan(conn, user_id, now).items)


def answer_daily_item(
    conn: psycopg.Connection[Any],
    user_id: int,
    point_id: int,
    answer: str,
    *,
    now: datetime,
    model: str = "",
) -> GradeResult:
    """Grade the answer to item `point_id` of the caller's day and return the graded result.

    Raises DailyItemAlreadyAnswered when the point has a daily or cold attempt since the start of
    the UTC day, and DailyItemNotFound when the point is not an item of today's plan.
    Raises ValueError when `now` is naive.
    """
    with conn.transaction():
        conn.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s, %s))",
            (f"{DAILY_LOCK_KEY_PREFIX}{user_id}:{point_id}", DAILY_LOCK_SEED),
        )
        if _answered_today(conn, user_id, point_id, now):
            raise DailyItemAlreadyAnswered(f"daily item {point_id} is already answered")
        plan = _plan(conn, user_id, now)
        item = next((entry for entry in plan.items if entry.point_id == point_id), None)
        if item is None:
            raise DailyItemNotFound(f"daily item {point_id} not found")
        if item.kind == KIND_COLD and plan.cold_test is not None:
            return _answer_cold(conn, plan.cold_test, item, answer, now)
        return grade_recall(conn, user_id, point_id, answer, at=now, mode=DAILY_MODE, model=model)


def _plan(conn: psycopg.Connection[Any], user_id: int, now: datetime) -> _Plan:
    if now.tzinfo is None:
        raise ValueError("daily session time must be timezone-aware")
    cold_test = pick_cold_test(conn, user_id, now, _cold_interval_days())
    candidates, texts = load_candidates(conn, user_id, now)
    cold_point = _cold_point(candidates, user_id, cold_test)
    points = plan_daily(
        user_id=str(user_id),
        candidates=candidates,
        goal_concepts=_goal_concepts(conn, user_id),
        requires=requires_edges(conn),
        known=known_states(conn, user_id),
        now=now,
        cold_test=cold_point,
    )
    items = tuple(
        DailyItem(
            point_id=int(point.point_id),
            concept_id=int(point.concept),
            kind=_kind(point, cold_point),
            qtype=point.qtype,
            question_text=texts[int(point.point_id)].question,
        )
        for point in points
    )
    return _Plan(items=items, cold_test=cold_test)


def _kind(point: CandidatePoint, cold_point: CandidatePoint | None) -> DailyKind:
    if cold_point is not None and point.point_id == cold_point.point_id:
        return KIND_COLD
    return KIND_REVIEW if point.state == "review" else KIND_NEW


def _cold_point(
    candidates: list[CandidatePoint], user_id: int, cold_test: ColdTest | None
) -> CandidatePoint | None:
    if cold_test is None:
        return None
    same_concept = [
        point
        for point in candidates
        if point.concept == str(cold_test.concept_id) and is_visible(point, str(user_id))
    ]
    if not same_concept:
        return None
    return min(same_concept, key=lambda point: int(point.point_id))


def _goal_concepts(conn: psycopg.Connection[Any], user_id: int) -> set[str]:
    return {
        str(concept_id) for goal in list_goals(conn, user_id) for concept_id in goal.concept_ids
    }


def _cold_interval_days() -> int:
    study = process_config().sections.get(STUDY_SECTION, {})
    if COLD_INTERVAL_KEY not in study:
        return DEFAULT_COLD_INTERVAL_DAYS
    return int(study[COLD_INTERVAL_KEY])


def _answered_today(
    conn: psycopg.Connection[Any], user_id: int, point_id: int, now: datetime
) -> bool:
    utc_now = now.astimezone(UTC)
    start_of_day = datetime.combine(utc_now.date(), MIDNIGHT, tzinfo=UTC)
    # A model-graded answer writes no attempt until its ask is read, so the queued or done grade
    # ask of the point counts too; a failed ask does not (the learner may answer again).
    row = conn.execute(
        "SELECT EXISTS (SELECT 1 FROM study_attempts WHERE user_id = %s AND point_id = %s "
        "AND mode IN (%s, %s) AND created_at >= %s) "
        "OR EXISTS (SELECT 1 FROM jobs WHERE user_id = %s AND kind = %s "
        "AND status IN ('queued', 'leased', 'done') AND created_at >= %s "
        "AND payload::jsonb ->> 'purpose' = %s "
        "AND payload::jsonb ->> 'mode' = %s "
        "AND payload::jsonb -> 'ref_ids' ->> 'point' = %s)",
        (
            user_id,
            point_id,
            DAILY_MODE,
            COLD_TEST_MODE,
            start_of_day,
            user_id,
            STUDY_ASK_KIND,
            start_of_day,
            GRADE,
            DAILY_MODE,
            str(point_id),
        ),
    ).fetchone()
    return row is not None and bool(row[0])


def _answer_cold(
    conn: psycopg.Connection[Any], cold_test: ColdTest, item: DailyItem, answer: str, now: datetime
) -> GradeResult:
    stored_answer, quote = _stored_answer(conn, item.point_id)
    verdict: Verdict = "correct" if is_exact_answer(stored_answer, answer) else "wrong"
    attempt_id = record_cold_test_answer(conn, cold_test, item.point_id, verdict, GRADER_EXACT, now)
    return GradeResult(status="graded", verdict=verdict, quote=quote, attempt_id=attempt_id)


def _stored_answer(conn: psycopg.Connection[Any], point_id: int) -> tuple[str, str]:
    row = conn.execute(
        "SELECT answer, quote FROM kg_points WHERE id = %s AND merged_into IS NULL", (point_id,)
    ).fetchone()
    if row is None:
        raise DailyItemNotFound(f"daily item {point_id} not found")
    return str(row[0] or ""), str(row[1] or "")
