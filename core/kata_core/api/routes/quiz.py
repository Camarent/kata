"""Quiz routes: request a source, serve the mini quiz, apply the answer.

The user id always comes from `current_user`, never from the body or the query. The answer is
checked here against the stored `answer_index`; the client sends only its choice. A correct answer
moves a New concept to Learning (D19); it never sets Known (D40) and a wrong answer changes nothing.
"""

from __future__ import annotations

import json
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user, get_cfg
from kata_core.api.routes.jobs import EnqueueResponse
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.jobs.queue import enqueue
from kata_core.quiz.allowlist import url_host
from kata_core.quiz.job_kinds import QUIZ_FETCH_KIND
from kata_core.storage.concepts import concept_mark_states, concept_visible, set_concept_mark
from kata_core.storage.quiz import MINI_QUIZ_MAX, get_question, list_mini_questions
from kata_core.storage.quiz_sources import (
    PENDING,
    REMOVED,
    TRUSTED,
    allowed_tier,
    ensure_seeded,
    list_source_rows,
    request_pending,
    row_status,
    set_source_status,
)

NEW_STATE = "new"
LEARNING_STATE = "learning"
MAX_URL_CHARS = 2000
MAX_PAGE_TEXT_CHARS = 200_000
MAX_CHOICE_INDEX = 100

router = APIRouter(prefix="/quiz")

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]


class SourceIn(BaseModel):
    url: str = Field(min_length=1, max_length=MAX_URL_CHARS)
    page_text: str | None = Field(default=None, max_length=MAX_PAGE_TEXT_CHARS)


class AllowedSourceOut(BaseModel):
    id: int
    host: str
    tier: int
    status: str


class QuestionOut(BaseModel):
    id: int
    question: str
    choices: list[str]
    source_url: str
    tier: int
    licence: str


class AnswerIn(BaseModel):
    question_id: int
    choice: int = Field(ge=0, le=MAX_CHOICE_INDEX)
    concept_id: int


class AnswerOut(BaseModel):
    correct: bool
    state: str


@router.get("/sources", response_model=list[AllowedSourceOut])
def list_allowed_sources(ctx: Caller, conn: Conn) -> list[AllowedSourceOut]:
    """The caller's trusted and pending hosts. Default hosts are seeded as trusted on the first call."""
    ensure_seeded(conn, ctx.user_id)
    return [
        AllowedSourceOut(id=row_id, host=source.host, tier=int(source.tier), status=source.status)
        for row_id, source in list_source_rows(conn, ctx.user_id)
        if source.status in (TRUSTED, PENDING)
    ]


@router.post(
    "/sources/{source_id}/trust",
    status_code=204,
    responses={404: {"description": "the row is not the caller's"}},
)
def trust_allowed_source(source_id: int, ctx: Caller, conn: Conn) -> None:
    """Mark the caller's row `source_id` trusted. 404 when the row is not the caller's."""
    _set_source_status_or_404(conn, ctx.user_id, source_id, TRUSTED)


@router.post(
    "/sources/{source_id}/revoke",
    status_code=204,
    responses={404: {"description": "the row is not the caller's"}},
)
def revoke_allowed_source(source_id: int, ctx: Caller, conn: Conn) -> None:
    """Mark the caller's row `source_id` removed. 404 when the row is not the caller's."""
    _set_source_status_or_404(conn, ctx.user_id, source_id, REMOVED)


def _set_source_status_or_404(
    conn: psycopg.Connection[Any], user_id: int, source_id: int, status: str
) -> None:
    if not set_source_status(conn, user_id, source_id, status):
        raise HTTPException(status_code=404, detail="source not found")


@router.post(
    "/sources",
    status_code=202,
    response_model=EnqueueResponse,
    responses={
        400: {
            "description": (
                "the URL has no host, or the host is pending: the owner must trust it "
                "first (nothing is fetched)"
            )
        }
    },
)
def request_source(body: SourceIn, ctx: Caller, conn: Conn) -> EnqueueResponse:
    """Queue a fetch of a source the caller trusts. An unknown host becomes a pending row and 400, before any fetch."""
    host = url_host(body.url)
    if host is None:
        raise HTTPException(status_code=400, detail="source is not on the allowlist")
    ensure_seeded(conn, ctx.user_id)
    if allowed_tier(conn, ctx.user_id, body.url) is None:
        written = request_pending(conn, ctx.user_id, host)
        # The 400 rolls the request back, so commit the pending row first.
        conn.commit()
        if not written:
            # Nothing written: a trusted row on a non-https URL, or a new host at the cap.
            if row_status(conn, ctx.user_id, host) == TRUSTED:
                raise HTTPException(status_code=400, detail="source is not on the allowlist")
            raise HTTPException(
                status_code=400,
                detail="too many pending sources: the owner must trust or remove one first",
            )
        raise HTTPException(
            status_code=400,
            detail="source is pending: the owner must trust it before a quiz uses it",
        )
    payload: dict[str, str] = {"url": body.url}
    if body.page_text is not None:
        payload["page_text"] = body.page_text
    job_id = enqueue(conn, ctx.user_id, json.dumps(payload), kind=QUIZ_FETCH_KIND)
    return EnqueueResponse(id=job_id)


@router.get("/mini", response_model=list[QuestionOut])
def get_mini_quiz(
    ctx: Caller,
    conn: Conn,
    cfg: Cfg,
    limit: Annotated[int | None, Query(ge=1, le=MINI_QUIZ_MAX)] = None,
) -> list[QuestionOut]:
    """Up to `mini_quiz_size` cached questions (at most 5) from the caller's trusted sources. No answer index, with the source link, tier and licence."""
    size = limit if limit is not None else cfg.get("quiz", "mini_quiz_size")
    return [QuestionOut(**row) for row in list_mini_questions(conn, ctx.user_id, size)]


@router.post(
    "/answer",
    response_model=AnswerOut,
    responses={
        404: {"description": "the question, or the concept, is not visible to the caller"},
        422: {"description": "the choice is not one of the question's choices"},
    },
)
def post_answer(body: AnswerIn, ctx: Caller, conn: Conn) -> AnswerOut:
    """Check one answer in core. A correct answer moves the concept from New to Learning only.

    404 when the question or the concept is not visible to the caller; 422 when the choice is not one of the question's choices.
    """
    question = get_question(conn, body.question_id)
    if question is None:
        raise HTTPException(status_code=404, detail="question not found")
    if body.choice >= len(question["choices"]):
        raise HTTPException(status_code=422, detail="choice is not one of the question's choices")
    if not concept_visible(conn, ctx.user_id, body.concept_id):
        raise HTTPException(status_code=404, detail="concept not found")
    correct = body.choice == question["answer_index"]
    state = concept_mark_states(conn, ctx.user_id, [body.concept_id]).get(
        body.concept_id, NEW_STATE
    )
    if correct and state == NEW_STATE:
        set_concept_mark(conn, ctx.user_id, body.concept_id, LEARNING_STATE, evidence="quiz answer")
        state = LEARNING_STATE
    return AnswerOut(correct=correct, state=state)
