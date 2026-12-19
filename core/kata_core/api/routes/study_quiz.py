"""Study quiz routes: create a quiz, read one, answer one item.

The user id always comes from `current_user`. A quiz of another user answers 404, as a missing one
does. An item answered a second time answers 409. An exact answer returns its verdict and quote at
once; a model answer returns `pending` with the ask id, polled through the study ask route.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user, get_cfg
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.model_routing import RoutingError
from kata_core.study.grading import grading_model
from kata_core.study.quizzes import (
    ItemAlreadyAnswered,
    Quiz,
    QuizItem,
    QuizNotFound,
    answer_item,
    create_quiz,
    get_quiz,
)

MAX_TEXT_CHARS = 2000

router = APIRouter(prefix="/v1/study/quizzes")

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]


class QuizItemOut(BaseModel):
    pos: int
    point_id: int
    qtype: str
    question_text: str
    attempt_id: int | None


class QuizOut(BaseModel):
    id: int
    items: list[QuizItemOut]


class AnswerIn(BaseModel):
    answer: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)


class AnswerOut(BaseModel):
    status: Literal["graded", "pending"]
    verdict: str | None
    quote: str
    attempt_id: int | None
    ask_id: int | None


def _quiz_out(quiz: Quiz) -> QuizOut:
    return QuizOut(id=quiz.id, items=[_item_out(item) for item in quiz.items])


def _item_out(item: QuizItem) -> QuizItemOut:
    return QuizItemOut(
        pos=item.pos,
        point_id=item.point_id,
        qtype=item.qtype,
        question_text=item.question_text,
        attempt_id=item.attempt_id,
    )


@router.post(
    "",
    status_code=201,
    response_model=QuizOut,
)
def post_quiz(ctx: Caller, conn: Conn) -> QuizOut:
    """Plan and store a quiz of the caller's due or new points."""
    return _quiz_out(create_quiz(conn, ctx.user_id, datetime.now(UTC)))


@router.get(
    "/{quiz_id}",
    response_model=QuizOut,
    responses={404: {"description": "no quiz with this id for the caller"}},
)
def get_one_quiz(quiz_id: int, ctx: Caller, conn: Conn) -> QuizOut:
    """One quiz of the caller. 404 for a missing quiz and for another user's quiz."""
    try:
        return _quiz_out(get_quiz(conn, ctx.user_id, quiz_id))
    except QuizNotFound as exc:
        raise HTTPException(status_code=404, detail="quiz not found") from exc


@router.post(
    "/{quiz_id}/items/{pos}/answer",
    response_model=AnswerOut,
    responses={
        404: {"description": "no quiz item with this id for the caller"},
        409: {"description": "the item is already answered or awaiting its model grade"},
        503: {"description": "the study_quick model chain is not configured"},
    },
)
def post_answer(
    quiz_id: int, pos: int, body: AnswerIn, ctx: Caller, conn: Conn, cfg: Cfg
) -> AnswerOut:
    """Grade the caller's answer to item `pos` of quiz `quiz_id`; one answer per item."""
    try:
        result = answer_item(
            conn,
            ctx.user_id,
            quiz_id,
            pos,
            body.answer,
            now=datetime.now(UTC),
            model=_model_name(cfg),
        )
    except QuizNotFound as exc:
        raise HTTPException(status_code=404, detail="quiz item not found") from exc
    except ItemAlreadyAnswered as exc:
        raise HTTPException(status_code=409, detail="quiz item already answered") from exc
    return AnswerOut(
        status=result.status,
        verdict=result.verdict,
        quote=result.quote,
        attempt_id=result.attempt_id,
        ask_id=result.ask_id,
    )


def _model_name(cfg: Config) -> str:
    """The grading engine's name for the model path. 503 when the study_quick chain is missing.

    Checked on every answer, exact ones included: grading needs the chain configured, and a quiz
    must not queue a grade ask with no engine name.
    """
    try:
        return grading_model(cfg)
    except RoutingError as exc:
        raise HTTPException(status_code=503, detail="study grading chain not configured") from exc
