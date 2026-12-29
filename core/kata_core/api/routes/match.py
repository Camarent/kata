"""Match routes: the open match questions, accept or reject one, and the concept merges with undo.

The user id always comes from `current_user`; no request field names a user. An unknown id is a
404. A question that is already answered the other way is a 409. Undo acts on one merge by id.

A match question is visible to a caller only when both of its concepts are visible to that caller
(`concept_visible`). The open question list shows only those. Accept and reject of a question with
a concept the caller cannot see answer 404 and change nothing. A concept merge belongs to one user:
the merge list of a concept, the merge detail and undo answer 404 for any other user, even on a
shared concept, and a merge of another user is never listed.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.graph.identity import (
    get_concept_merge,
    list_concept_merges,
    undo_concept_merge,
)
from kata_core.graph.match_apply import accept_question, reject_question
from kata_core.graph.match_reads import list_open_questions, question_concepts
from kata_core.storage.concepts import concept_visible

router = APIRouter(prefix="/v1/graph")

Caller = Annotated[UserContext, Depends(current_user)]

QUESTION_NOT_FOUND = "question not found"
MERGE_NOT_FOUND = "merge not found"
CONCEPT_NOT_FOUND = "concept not found"


class MatchQuestionOut(BaseModel):
    id: int
    from_concept_id: int
    to_concept_id: int
    answer: str
    quote: str | None
    model: str | None
    prompt_version: str | None


class ConceptMergeOut(BaseModel):
    id: int
    canonical_id: int
    merged_id: int
    quote: str | None
    model: str | None
    prompt_version: str | None
    undone: bool


class QuestionDecisionOut(BaseModel):
    id: int
    state: Literal["accepted", "rejected"]


@router.get("/match/questions", response_model=list[MatchQuestionOut])
def get_match_questions(ctx: Caller, conn: Conn) -> list[dict[str, Any]]:
    """The match questions still open whose two concepts the caller can see, oldest first."""
    return [
        question
        for question in list_open_questions(conn)
        if _sees_both(conn, ctx.user_id, question["from_concept_id"], question["to_concept_id"])
    ]


@router.post(
    "/match/questions/{question_id}/accept",
    response_model=QuestionDecisionOut,
    responses={
        404: {"description": QUESTION_NOT_FOUND},
        409: {"description": "already rejected"},
    },
)
def post_accept_question(question_id: int, ctx: Caller, conn: Conn) -> dict[str, Any]:
    """Apply the answer of an open question and mark it accepted. Accepting twice is a no-op."""
    _require_question_visible(conn, ctx.user_id, question_id)
    _decide(lambda: accept_question(conn, ctx.user_id, question_id))
    return {"id": question_id, "state": "accepted"}


@router.post(
    "/match/questions/{question_id}/reject",
    response_model=QuestionDecisionOut,
    responses={
        404: {"description": QUESTION_NOT_FOUND},
        409: {"description": "already accepted"},
    },
)
def post_reject_question(question_id: int, ctx: Caller, conn: Conn) -> dict[str, Any]:
    """Mark an open question rejected. Nothing is applied. Rejecting twice is a no-op."""
    _require_question_visible(conn, ctx.user_id, question_id)
    _decide(lambda: reject_question(conn, ctx.user_id, question_id))
    return {"id": question_id, "state": "rejected"}


def _sees_both(conn: Conn, user_id: int, from_id: int, to_id: int) -> bool:
    """True when the user can see both concepts of a match question."""
    return concept_visible(conn, user_id, from_id) and concept_visible(conn, user_id, to_id)


def _require_question_visible(conn: Conn, user_id: int, question_id: int) -> None:
    """404 for a question that is missing or has a concept the user cannot see."""
    pair = question_concepts(conn, question_id)
    if pair is None or not _sees_both(conn, user_id, *pair):
        raise HTTPException(status_code=404, detail=QUESTION_NOT_FOUND)


def _decide(decide: Callable[[], None]) -> None:
    """Run one decision; 404 for an unknown question, 409 for one already decided the other way."""
    try:
        decide()
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=QUESTION_NOT_FOUND) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get(
    "/concepts/{concept_id}/merges",
    response_model=list[ConceptMergeOut],
    responses={404: {"description": CONCEPT_NOT_FOUND}},
)
def get_concept_merges(concept_id: int, ctx: Caller, conn: Conn) -> list[dict[str, Any]]:
    """Every merge that touches the concept, active or undone, newest first."""
    if not concept_visible(conn, ctx.user_id, concept_id):
        raise HTTPException(status_code=404, detail=CONCEPT_NOT_FOUND)
    return list_concept_merges(conn, ctx.user_id, concept_id)


@router.get(
    "/merges/{merge_id}",
    response_model=ConceptMergeOut,
    responses={404: {"description": MERGE_NOT_FOUND}},
)
def get_merge_detail(merge_id: int, ctx: Caller, conn: Conn) -> dict[str, Any]:
    """One concept merge with the quote, model, prompt version and undone state of its answer."""
    merge_row = get_concept_merge(conn, ctx.user_id, merge_id)
    if merge_row is None:
        raise HTTPException(status_code=404, detail=MERGE_NOT_FOUND)
    return merge_row


@router.post(
    "/merges/{merge_id}/undo",
    response_model=ConceptMergeOut,
    responses={404: {"description": MERGE_NOT_FOUND}},
)
def post_undo_merge(merge_id: int, ctx: Caller, conn: Conn) -> dict[str, Any]:
    """Undo one concept merge so the merged concept is its own row again. Undoing twice is a no-op."""
    if get_concept_merge(conn, ctx.user_id, merge_id) is None:
        raise HTTPException(status_code=404, detail=MERGE_NOT_FOUND)
    undo_concept_merge(conn, ctx.user_id, merge_id)
    undone = get_concept_merge(conn, ctx.user_id, merge_id)
    if undone is None:
        raise HTTPException(status_code=404, detail=MERGE_NOT_FOUND)
    return undone
