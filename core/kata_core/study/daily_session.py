"""Daily session store (task-6): the items of the caller's day and one graded answer per item.

`daily_items` loads the candidates, the goal concepts, the requires edges and the known states,
takes the open cold test from `pick_cold_test` and plans the day with `plan_daily`. The cold test's
point is the caller's visible point of the cold concept with the lowest id. `answer_daily_item`
grades one item of that plan: a cold item through `record_cold_test_answer` (exact check, verdict
correct or wrong), any other item through `grade_recall` in mode `daily`. An item answered today
with the same text returns its recorded result; another text is refused as already answered (see
`recorded_answer`). The answer holds a transaction-scoped advisory lock on the item, so two concurrent
answers of one item cannot both pass the check.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, time
from typing import Any, Final, Literal

import psycopg

from kata_core.study.cold_tests import (
    COLD_TEST_MODE,
    ColdTest,
    pick_cold_test,
    record_cold_test_answer,
)
from kata_core.planning.goals_store import active_track_goals
from kata_core.study.daily import NextStep, plan_daily, plan_next_step
from kata_core.study.goals import list_goals
from kata_core.trainer.lesson_store import next_lesson
from kata_core.study.grading import (
    GRADER_EXACT,
    GradeResult,
    grade_recall,
    is_exact_answer,
    recorded_answer,
)
from kata_core.study.scheduler import Verdict
from kata_core.study.quizzes import known_states, load_candidates, requires_edges
from kata_core.study.session import CandidatePoint, is_visible
from kata_core.study.settings import study_setting_int
from kata_core.study.visibility import point_visible_to

DAILY_MODE = "daily"
# The modes whose answers make an item of the day answered.
ANSWER_MODES = (DAILY_MODE, COLD_TEST_MODE)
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
    """The item already has a different answer today; the same answer sent again is not refused."""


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
    the UTC day, and DailyItemNotFound when the point is not an item of today's plan. A point the
    caller cannot see (see `point_visible_to`) is DailyItemNotFound even when the caller answered it
    today: a point reported or merged after the answer is not replayed.
    Raises ValueError when `now` is naive.
    """
    with conn.transaction():
        conn.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s, %s))",
            (f"{DAILY_LOCK_KEY_PREFIX}{user_id}:{point_id}", DAILY_LOCK_SEED),
        )
        if not point_visible_to(conn, user_id, point_id):
            raise DailyItemNotFound(f"daily item {point_id} not found")
        recorded = recorded_answer(conn, user_id, point_id, ANSWER_MODES, _start_of_day(now))
        if recorded is not None:
            if recorded.answer != answer:
                raise DailyItemAlreadyAnswered(f"daily item {point_id} is already answered")
            return recorded.result
        plan = _plan(conn, user_id, now)
        item = next((entry for entry in plan.items if entry.point_id == point_id), None)
        if item is None:
            raise DailyItemNotFound(f"daily item {point_id} not found")
        if item.kind == KIND_COLD and plan.cold_test is not None:
            return _answer_cold(conn, plan.cold_test, item, answer, now)
        return grade_recall(conn, user_id, point_id, answer, at=now, mode=DAILY_MODE, model=model)


def daily_next_step(conn: psycopg.Connection[Any], user_id: int) -> NextStep | None:
    """The next thing to do for `user_id` when the day is empty.

    The next lesson of the oldest accepted unfinished path comes first (see `next_lesson`). Else the
    next concept to read; None when there is no goal.
    Goals are the user's unarchived study goals and the goals of the user's active tracks.
    """
    lesson = next_lesson(conn, user_id)
    if lesson is not None:
        return NextStep(
            kind="lesson",
            goal_name=lesson.goal_name,
            concept_id=None,
            concept_name=None,
            course_id=lesson.course_id,
            lesson_id=lesson.lesson_id,
            lesson_title=lesson.title,
        )
    goals = _goals_with_concepts(conn, user_id)
    concept_ids = {concept_id for _, ids in goals for concept_id in ids}
    return plan_next_step(
        goals=goals,
        labels=_concept_labels(conn, concept_ids),
        requires=requires_edges(conn),
        known=known_states(conn, user_id),
    )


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
        answered_point_ids=_answered_point_ids(conn, user_id, _start_of_day(now)),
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


def _goals_with_concepts(
    conn: psycopg.Connection[Any], user_id: int
) -> list[tuple[str, list[int]]]:
    study = [(goal.text, goal.concept_ids) for goal in list_goals(conn, user_id)]
    return study + active_track_goals(conn, user_id)


def _goal_concepts(conn: psycopg.Connection[Any], user_id: int) -> set[str]:
    return {
        str(concept_id)
        for _, concept_ids in _goals_with_concepts(conn, user_id)
        for concept_id in concept_ids
    }


def _concept_labels(conn: psycopg.Connection[Any], concept_ids: set[int]) -> dict[int, str]:
    if not concept_ids:
        return {}
    rows = conn.execute(
        "SELECT id, label FROM concepts WHERE id = ANY(%s)", (sorted(concept_ids),)
    ).fetchall()
    return {int(concept_id): str(label) for concept_id, label in rows}


def _answered_point_ids(conn: psycopg.Connection[Any], user_id: int, since: datetime) -> set[str]:
    rows = conn.execute(
        "SELECT DISTINCT point_id FROM study_attempts "
        "WHERE user_id = %s AND mode = ANY(%s) AND created_at >= %s",
        (user_id, list(ANSWER_MODES), since),
    ).fetchall()
    return {str(point_id) for (point_id,) in rows}


def _cold_interval_days() -> int:
    return study_setting_int(COLD_INTERVAL_KEY, DEFAULT_COLD_INTERVAL_DAYS)


def _start_of_day(now: datetime) -> datetime:
    return datetime.combine(now.astimezone(UTC).date(), MIDNIGHT, tzinfo=UTC)


def _answer_cold(
    conn: psycopg.Connection[Any], cold_test: ColdTest, item: DailyItem, answer: str, now: datetime
) -> GradeResult:
    stored_answer, quote = _stored_answer(conn, item.point_id)
    verdict: Verdict = "correct" if is_exact_answer(stored_answer, answer) else "wrong"
    attempt_id = record_cold_test_answer(
        conn, cold_test, item.point_id, verdict, GRADER_EXACT, now, answer=answer
    )
    return GradeResult(status="graded", verdict=verdict, quote=quote, attempt_id=attempt_id)


def _stored_answer(conn: psycopg.Connection[Any], point_id: int) -> tuple[str, str]:
    row = conn.execute(
        "SELECT answer, quote FROM kg_points WHERE id = %s AND merged_into IS NULL", (point_id,)
    ).fetchone()
    if row is None:
        raise DailyItemNotFound(f"daily item {point_id} not found")
    return str(row[0] or ""), str(row[1] or "")
