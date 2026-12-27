"""Exam-mode proposal routes: list a closed session's proposals, then confirm or dismiss one.

Every route first settles the session's lazy idle end, so a session that went idle counts as closed.
The user id always comes from `current_user`. An open session answers 409, another user's session
or an unknown id answers 404, and a proposal that cannot be applied as asked answers 422.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user, get_cfg
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.exam_mode.errors import SessionOpenError
from kata_core.exam_mode.proposals import (
    EmptyReason,
    ProposalError,
    SessionNotFoundError,
    confirm,
    dismiss,
    empty_reason,
    list_proposals,
)
from kata_core.exam_mode.sessions import read_session
from kata_core.storage.exam_mode import StoredDecision

router = APIRouter(prefix="/exam-mode")

KEY_MAX_CHARS = 300

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]


class ConfirmIn(BaseModel):
    key: str = Field(min_length=1, max_length=KEY_MAX_CHARS)
    topic_id: int | None = None


class DismissIn(BaseModel):
    key: str = Field(min_length=1, max_length=KEY_MAX_CHARS)


class DecisionOut(BaseModel):
    decision: str
    concept_id: int | None


class ProposalOut(BaseModel):
    key: str
    concept_id: int | None
    topic_id: int | None
    name: str | None
    target: str
    decision: DecisionOut | None


class WhyOut(BaseModel):
    reason: EmptyReason | None


def _now() -> datetime:
    """The request's clock reading. Tests patch this to run on a controlled clock."""
    return datetime.now(UTC)


def _settle(conn: psycopg.Connection[Any], ctx: UserContext, cfg: Config, session_id: int) -> None:
    """Apply the lazy idle end; 404 for another user's session or an unknown id."""
    timeout = int(cfg.get("exam_mode", "idle_timeout_seconds"))
    if read_session(conn, ctx.user_id, session_id, timeout, _now()) is None:
        raise HTTPException(status_code=404, detail="session not found")


def _decision_out(stored: StoredDecision | None) -> DecisionOut | None:
    if stored is None:
        return None
    return DecisionOut(decision=stored.decision, concept_id=stored.concept_id)


@router.get(
    "/sessions/{session_id}/proposals",
    response_model=list[ProposalOut],
    responses={
        404: {"description": "another user's session id, or an unknown id"},
        409: {"description": "session still open; a lazily idle session ends first"},
    },
)
def proposals(session_id: int, ctx: Caller, conn: Conn, cfg: Cfg) -> list[ProposalOut]:
    """The closed session's proposals with their stored decision. 409 while the session is open."""
    _settle(conn, ctx, cfg, session_id)
    try:
        found = list_proposals(conn, ctx.user_id, session_id)
    except SessionOpenError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=404, detail="session not found") from exc
    return [
        ProposalOut(
            key=item.key,
            concept_id=item.concept_id,
            topic_id=item.topic_id,
            name=item.name,
            target=item.target,
            decision=_decision_out(item.decision),
        )
        for item in found
    ]


@router.get(
    "/sessions/{session_id}/proposals/why",
    response_model=WhyOut,
    responses={
        404: {"description": "another user's session id, or an unknown id"},
        409: {"description": "session still open; a lazily idle session ends first"},
    },
)
def proposals_why(session_id: int, ctx: Caller, conn: Conn, cfg: Cfg) -> WhyOut:
    """Why the closed session has no proposals; null reason when it has some. 409 while open."""
    _settle(conn, ctx, cfg, session_id)
    try:
        reason = empty_reason(conn, ctx.user_id, session_id)
    except SessionOpenError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=404, detail="session not found") from exc
    return WhyOut(reason=reason)


@router.post(
    "/sessions/{session_id}/proposals/confirm",
    response_model=DecisionOut,
    responses={
        404: {"description": "another user's session id, or an unknown id"},
        409: {"description": "session still open"},
        422: {
            "description": (
                "no such proposal key, a concept or topic not visible to the user, "
                "or a name proposal without topic_id"
            )
        },
    },
)
def confirm_proposal(
    session_id: int, body: ConfirmIn, ctx: Caller, conn: Conn, cfg: Cfg
) -> DecisionOut:
    """Mark the proposal's concept learning. A repeat call returns the stored decision."""
    _settle(conn, ctx, cfg, session_id)
    try:
        stored = confirm(conn, ctx.user_id, session_id, body.key, body.topic_id)
    except SessionOpenError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=404, detail="session not found") from exc
    except ProposalError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return DecisionOut(decision=stored.decision, concept_id=stored.concept_id)


@router.post(
    "/sessions/{session_id}/proposals/dismiss",
    response_model=DecisionOut,
    responses={
        404: {"description": "another user's session id, or an unknown id"},
        409: {"description": "session still open"},
        422: {"description": "no such proposal key in the session"},
    },
)
def dismiss_proposal(
    session_id: int, body: DismissIn, ctx: Caller, conn: Conn, cfg: Cfg
) -> DecisionOut:
    """Drop the proposal. A repeat call returns the stored decision."""
    _settle(conn, ctx, cfg, session_id)
    try:
        stored = dismiss(conn, ctx.user_id, session_id, body.key)
    except SessionOpenError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=404, detail="session not found") from exc
    except ProposalError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return DecisionOut(decision=stored.decision, concept_id=stored.concept_id)
