"""Quiz routes: request a source, serve the mini quiz, apply the answer.

The user id always comes from `current_user`, never from the body or the query. The answer is
checked here against the stored `answer_index`; the client sends only its choice. A correct answer
moves a New concept to Learning (D19); it never sets Known (D40). A wrong answer on a Known concept keeps it Known and opens a lower question.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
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
from kata_core.quiz.scope import source_key, track_source_keys
from kata_core.quiz.tested_concept import find as find_tested_concept
from kata_core.storage.learning_record import DEFAULT_CONFIDENCE
from kata_core.study.answers import record_answer
from kata_core.study.attempts import NewAttempt
from kata_core.storage.concepts import (
    concept_label,
    concept_visible,
)
from kata_core.quiz.page_quiz import (
    serve_page_rows,
    store_page_questions,
    store_scanned_page_questions,
)
from kata_core.storage.quiz import (
    MINI_QUIZ_MAX,
    get_question,
    list_mini_questions,
    point_concept_id,
)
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
SOURCE_QUIZ_MODE = "source_quiz"
CHOICE_QTYPE = "choice"
EXACT_GRADER = "exact"
QUIZ_BASIS = "quiz"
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
    # Optional: when absent the concept is the one the question tests (tested_concept.find).
    concept_id: int | None = None


class AnswerConceptOut(BaseModel):
    id: int
    label: str
    state: str


class AnswerOut(BaseModel):
    correct: bool
    state: str
    right_index: int = 0
    quote: str = ""
    concept: AnswerConceptOut | None = None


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
            detail={
                "code": "source_pending",
                "message": "source is pending: the owner must trust it before a quiz uses it",
            },
        )
    payload: dict[str, str] = {"url": body.url}
    if body.page_text is not None:
        payload["page_text"] = body.page_text
    job_id = enqueue(conn, ctx.user_id, json.dumps(payload), kind=QUIZ_FETCH_KIND)
    return EnqueueResponse(id=job_id)


@router.get(
    "/mini",
    response_model=list[QuestionOut],
    responses={
        404: {"description": "the track is missing or is not the caller's"},
        422: {"description": "page_url and track_id were both given"},
    },
)
def get_mini_quiz(
    ctx: Caller,
    conn: Conn,
    cfg: Cfg,
    limit: Annotated[int | None, Query(ge=1, le=MINI_QUIZ_MAX)] = None,
    page_url: Annotated[str | None, Query(min_length=1, max_length=MAX_URL_CHARS)] = None,
    track_id: Annotated[int | None, Query()] = None,
) -> list[QuestionOut]:
    """Up to `mini_quiz_size` questions (at most 5) the caller owns, from the caller's trusted sources.

    With `page_url`, the page's own questions come first, built from its points with no model call
    (at least 3 distinct answers), then the cached questions of that page. With `track_id` or with
    neither, the page questions of the caller's scanned pages come first (only the track's pages with
    `track_id`), of any host, built before serving; the cached questions follow and keep the trusted-host
    rule. Both `page_url` and `track_id` at once is 422. Page questions are served only while they match
    the page's current points. No answer index, with the source link, tier and licence.
    """
    if page_url is not None and track_id is not None:
        raise HTTPException(status_code=422, detail="give page_url or track_id, not both")
    size = limit if limit is not None else min(cfg.get("quiz", "mini_quiz_size"), MINI_QUIZ_MAX)
    scope: frozenset[str] | None = None
    if page_url is not None:
        try:
            scope = frozenset({source_key(page_url)})
        except ValueError as err:
            raise HTTPException(
                status_code=422, detail=f"page_url is not a valid address: {err}"
            ) from err
        store_page_questions(conn, ctx.user_id, page_url)
    elif track_id is not None:
        keys = track_source_keys(conn, ctx.user_id, track_id)
        if keys is None:
            raise HTTPException(status_code=404, detail="track not found")
        scope = frozenset(keys)
        store_scanned_page_questions(conn, ctx.user_id, size, scope)
    else:
        store_scanned_page_questions(conn, ctx.user_id, size, None)
    page_rows = serve_page_rows(conn, ctx.user_id, scope)
    page_rows = page_rows[:size]
    cached = list_mini_questions(conn, ctx.user_id, size - len(page_rows), scope)
    return [QuestionOut(**row) for row in page_rows + cached]


@router.post(
    "/answer",
    response_model=AnswerOut,
    responses={
        404: {"description": "the question, or the concept, is not visible to the caller"},
        422: {"description": "the choice is not one of the question's choices"},
    },
)
def post_answer(body: AnswerIn, ctx: Caller, conn: Conn) -> AnswerOut:
    """Check one answer in core and move the concept's mark on the answer.

    A correct answer moves the concept from New to Learning only; a wrong answer on a Known concept
    keeps it Known and opens a lower question. Neither ever sets Known. With no concept, nothing is
    written and state is new.
    The answer shows the right choice index, the quote and the concept.

    404 when the question is not the caller's or the concept is not visible to the caller; 422 when
    the choice is not one of the question's choices.
    """
    question = get_question(conn, body.question_id)
    if question is None or question["owner_user_id"] != ctx.user_id:
        raise HTTPException(status_code=404, detail="question not found")
    if body.choice >= len(question["choices"]):
        raise HTTPException(status_code=422, detail="choice is not one of the question's choices")
    concept_id = _answer_concept_id(conn, ctx.user_id, body, question)
    correct = body.choice == question["answer_index"]
    if concept_id is None:
        return AnswerOut(
            correct=correct,
            state=NEW_STATE,
            right_index=question["answer_index"],
            quote=question["quote"],
        )
    recorded = record_answer(
        conn,
        NewAttempt(
            user_id=ctx.user_id,
            mode=SOURCE_QUIZ_MODE,
            qtype=CHOICE_QTYPE,
            verdict="correct" if correct else "wrong",
            grader=EXACT_GRADER,
            at=datetime.now(UTC),
            concept_id=concept_id,
            point_id=question["point_id"],
            asked=question["question"],
            answer=question["choices"][body.choice],
        ),
        SOURCE_QUIZ_MODE,
        state=LEARNING_STATE,
        confidence=DEFAULT_CONFIDENCE,
        basis=QUIZ_BASIS,
    )
    state = recorded.state
    return AnswerOut(
        correct=correct,
        state=state,
        right_index=question["answer_index"],
        quote=question["quote"],
        concept=AnswerConceptOut(id=concept_id, label=concept_label(conn, concept_id), state=state),
    )


def _answer_concept_id(
    conn: psycopg.Connection[Any], user_id: int, body: AnswerIn, question: dict[str, Any]
) -> int | None:
    """The concept the answer marks: the body's `concept_id` when given (must be visible to the
    caller, else 404); otherwise the concept of the question's point for a page question; otherwise
    the concept the question tests, or None when no label occurs."""
    if body.concept_id is not None:
        if not concept_visible(conn, user_id, body.concept_id):
            raise HTTPException(status_code=404, detail="concept not found")
        return body.concept_id
    if question["point_id"] is not None:
        return point_concept_id(conn, question["point_id"])
    tested = find_tested_concept(
        conn,
        user_id,
        question["question"],
        question["choices"][question["answer_index"]],
        question["quote"],
    )
    return None if tested is None else tested.concept_id
