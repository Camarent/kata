"""Study daily routes: read the caller's day and answer one item of it.

The day holds up to three due or near-due review points, one new core point of an active goal and
the open cold test's point, last. The user id always comes from `current_user`. An item answered
again answers 409; a point that is not on the caller's day, or another user's, answers 404.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user, get_cfg
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.api.routes.study_support import grading_model_or_503
from kata_core.study.daily_session import (
    DailyItemAlreadyAnswered,
    DailyItemNotFound,
    answer_daily_item,
    daily_items,
    daily_next_step,
)

MAX_TEXT_CHARS = 2000

router = APIRouter(prefix="/v1/study/daily")

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]


class DailyItemOut(BaseModel):
    point_id: int
    concept_id: int
    kind: Literal["review", "new", "cold"]
    qtype: str
    question_text: str


class NextStepOut(BaseModel):
    kind: Literal["read", "add_source", "lesson"]
    goal_name: str
    concept_id: int | None
    concept_name: str | None
    course_id: int | None = None
    lesson_id: int | None = None
    lesson_title: str | None = None


class DailyOut(BaseModel):
    items: list[DailyItemOut]
    next_step: NextStepOut | None = None


class AnswerIn(BaseModel):
    answer: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)


class AnswerOut(BaseModel):
    status: Literal["graded", "pending"]
    verdict: str | None
    quote: str
    attempt_id: int | None
    ask_id: int | None


@router.get("", response_model=DailyOut)
def get_daily(ctx: Caller, conn: Conn) -> DailyOut:
    """The caller's items for today: due reviews, one new core point, then the cold test's point.

    When the day is empty, `next_step` names the next lesson of an accepted path, else the next concept
    to read (or that a goal needs a source).
    """
    items = daily_items(conn, ctx.user_id, datetime.now(UTC))
    next_step = None if items else daily_next_step(conn, ctx.user_id)
    return DailyOut(
        items=[
            DailyItemOut(
                point_id=item.point_id,
                concept_id=item.concept_id,
                kind=item.kind,
                qtype=item.qtype,
                question_text=item.question_text,
            )
            for item in items
        ],
        next_step=None
        if next_step is None
        else NextStepOut(
            kind=next_step.kind,
            goal_name=next_step.goal_name,
            concept_id=next_step.concept_id,
            concept_name=next_step.concept_name,
            course_id=next_step.course_id,
            lesson_id=next_step.lesson_id,
            lesson_title=next_step.lesson_title,
        ),
    )


@router.post(
    "/items/{point_id}/answer",
    response_model=AnswerOut,
    responses={
        404: {"description": "no item of today's day with this point id for the caller"},
        409: {"description": "the item is already answered today"},
        503: {"description": "the study_quick model chain is not configured"},
    },
)
def post_answer(point_id: int, body: AnswerIn, ctx: Caller, conn: Conn, cfg: Cfg) -> AnswerOut:
    """Grade the caller's answer to item `point_id` of today's day; one answer per item."""
    model = grading_model_or_503(cfg)
    try:
        result = answer_daily_item(
            conn,
            ctx.user_id,
            point_id,
            body.answer,
            now=datetime.now(UTC),
            model=model,
        )
    except DailyItemNotFound as exc:
        raise HTTPException(status_code=404, detail="daily item not found") from exc
    except DailyItemAlreadyAnswered as exc:
        raise HTTPException(status_code=409, detail="daily item already answered") from exc
    return AnswerOut(
        status=result.status,
        verdict=result.verdict,
        quote=result.quote,
        attempt_id=result.attempt_id,
        ask_id=result.ask_id,
    )
