"""Learning record routes: a concept's state and evidence, the open lower questions, and the answer.

The user id always comes from `current_user`; no request field names a user. A concept the caller
cannot see answers 404, as does a missing concept. A lower question of another user, or a missing
one, answers 404 and changes nothing. A question that is no longer open answers 409.
"""

from __future__ import annotations

from dataclasses import asdict
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, StrictBool

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.storage.concepts import concept_visible
from kata_core.storage.learning_record import LowerQuestionClosedError
from kata_core.storage.lower_questions import (
    answer_question,
    concept_record,
    open_questions,
    question_concept_id,
)

router = APIRouter(prefix="/v1/learning-record")

Caller = Annotated[UserContext, Depends(current_user)]

CONCEPT_NOT_FOUND = "concept not found"
QUESTION_NOT_FOUND = "question not found"
QUESTION_ANSWERED = "question already answered"
EVIDENCE_LIMIT_DEFAULT = 20
EVIDENCE_LIMIT_MIN = 1
EVIDENCE_LIMIT_MAX = 100


class EvidenceOut(BaseModel):
    id: int
    kind: str
    outcome: str
    detail: str
    asked: str
    answer: str
    from_state: str | None
    to_state: str | None
    time: datetime


class ConceptRecordOut(BaseModel):
    label: str
    state: str
    confidence: str | None
    source: str | None
    updated_at: datetime | None
    evidence: list[EvidenceOut]


class OpenQuestionOut(BaseModel):
    id: int
    concept_id: int
    label: str
    kind: str
    outcome: str
    detail: str
    asked: str
    answer: str
    time: datetime


class AnswerIn(BaseModel):
    lower: StrictBool


class AnswerOut(BaseModel):
    concept_id: int
    state: str | None


@router.get(
    "/concepts/{concept_id}",
    response_model=ConceptRecordOut,
    responses={404: {"description": CONCEPT_NOT_FOUND}},
)
def get_concept_record(
    concept_id: int,
    ctx: Caller,
    conn: Conn,
    limit: Annotated[
        int, Query(ge=EVIDENCE_LIMIT_MIN, le=EVIDENCE_LIMIT_MAX)
    ] = EVIDENCE_LIMIT_DEFAULT,
) -> dict[str, Any]:
    """The state of a concept the caller can see, with its newest evidence rows."""
    if not concept_visible(conn, ctx.user_id, concept_id):
        raise HTTPException(status_code=404, detail=CONCEPT_NOT_FOUND)
    try:
        record = concept_record(conn, ctx.user_id, concept_id, limit=limit)
    except LookupError as err:
        raise HTTPException(status_code=404, detail=CONCEPT_NOT_FOUND) from err
    return asdict(record)


@router.get("/questions", response_model=list[OpenQuestionOut])
def get_open_questions(ctx: Caller, conn: Conn) -> list[dict[str, Any]]:
    """The open lower questions of the caller, oldest first, each with the failed answer."""
    return [asdict(question) for question in open_questions(conn, ctx.user_id)]


@router.post(
    "/questions/{question_id}/answer",
    response_model=AnswerOut,
    responses={
        404: {"description": QUESTION_NOT_FOUND},
        409: {"description": QUESTION_ANSWERED},
    },
)
def post_answer_question(
    question_id: int, body: AnswerIn, ctx: Caller, conn: Conn
) -> dict[str, Any]:
    """Answer an open lower question: `lower` true sets the concept to Learning, false keeps it Known."""
    concept_id = question_concept_id(conn, ctx.user_id, question_id)
    if concept_id is None:
        raise HTTPException(status_code=404, detail=QUESTION_NOT_FOUND)
    try:
        recorded = answer_question(conn, ctx.user_id, question_id, lower=body.lower)
    except LookupError as err:
        raise HTTPException(status_code=404, detail=QUESTION_NOT_FOUND) from err
    except LowerQuestionClosedError as err:
        raise HTTPException(status_code=409, detail=QUESTION_ANSWERED) from err
    return {"concept_id": concept_id, "state": recorded.state}
