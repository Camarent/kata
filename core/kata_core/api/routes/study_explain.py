"""Explain back routes: queue the learner's explanation of a concept, then read the marked result.

The user id always comes from `current_user`, never from the body. The model reply is applied by the
study output hook; these routes only queue the ask and read its outcome.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.study.explain_back import ExplainOutcome, queue_explain_back, read_outcome

MAX_EXPLANATION_CHARS = 4000

router = APIRouter(prefix="/study/explain-back")

Caller = Annotated[UserContext, Depends(current_user)]


class ExplainIn(BaseModel):
    concept_id: int = Field(gt=0)
    explanation: str = Field(min_length=1, max_length=MAX_EXPLANATION_CHARS)


class ExplainQueuedOut(BaseModel):
    job_id: int
    status: Literal["pending"]


class WrongOut(BaseModel):
    point_id: int
    detail: str


class FollowUpOut(BaseModel):
    point_id: int
    question: str


class ExplainResultOut(BaseModel):
    job_id: int
    status: Literal["pending", "answered", "failed"]
    covered: list[int] = []
    missed: list[int] = []
    wrong: list[WrongOut] = []
    follow_up: FollowUpOut | None = None


@router.post(
    "",
    status_code=202,
    responses={
        404: {"description": "concept is not visible to the caller"},
        422: {"description": "concept has no visible points to explain back"},
    },
)
def request_explain_back(body: ExplainIn, ctx: Caller, conn: Conn) -> ExplainQueuedOut:
    """Queue the explanation for the model to mark against the concept's points."""
    try:
        job_id = queue_explain_back(conn, ctx.user_id, body.concept_id, body.explanation)
    except LookupError as err:
        raise HTTPException(status_code=404, detail=str(err)) from err
    except ValueError as err:
        raise HTTPException(status_code=422, detail=str(err)) from err
    return ExplainQueuedOut(job_id=job_id, status="pending")


@router.get(
    "/{job_id}",
    responses={404: {"description": "no explain back ask with this id for the caller"}},
)
def get_explain_back(job_id: int, ctx: Caller, conn: Conn) -> ExplainResultOut:
    """Return the ask status; once answered, the covered, missed and wrong points and the follow-up."""
    outcome = read_outcome(conn, job_id, ctx.user_id)
    if outcome is None:
        raise HTTPException(status_code=404, detail=f"no explain back ask {job_id}")
    return _result_out(outcome)


def _result_out(outcome: ExplainOutcome) -> ExplainResultOut:
    result = outcome.result
    if result is None:
        return ExplainResultOut(job_id=outcome.job_id, status=outcome.status)
    follow = outcome.follow_up
    return ExplainResultOut(
        job_id=outcome.job_id,
        status=outcome.status,
        covered=list(result.covered),
        missed=list(result.missed),
        wrong=[WrongOut(point_id=w.point_id, detail=w.detail) for w in result.wrong],
        follow_up=None
        if follow is None
        else FollowUpOut(point_id=follow.point_id, question=follow.question),
    )
