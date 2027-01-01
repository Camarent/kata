"""Study assistant routes: start a conversation for a mode, post a turn, read a conversation.

The user id always comes from `current_user`. Another user's conversation answers 404, as a missing
one does. A mode button turn runs its target in the same transaction as the user turn: when the target
fails, neither turn is stored. A free-text turn queues a tutor ask; its user turn carries the ask id.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from kata_core.api.deps import Conn, current_user, get_cfg
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.study.asks import without_jsonb_unsafe
from kata_core.study.assistant import (
    AssistantLimits,
    Conversation,
    ButtonTargetMissing,
    CheckAlreadyAnswered,
    CheckTurnNotFound,
    ConversationNotFound,
    TurnInput,
    get_conversation,
    post_turn,
    start_conversation,
)

MAX_TEXT_CHARS = 2000
MAX_SELECTION_CHARS = 20000

router = APIRouter(prefix="/v1/study/assistant")

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]

StartMode = Literal["assistant", "explain_back", "quiz", "daily", "offer"]
Button = Literal["explain_back", "quiz", "calibrate", "daily", "report"]


class StartIn(BaseModel):
    mode: StartMode
    page_url: str = Field(default="", max_length=MAX_TEXT_CHARS)
    page_title: str = Field(default="", max_length=MAX_TEXT_CHARS)


class TurnIn(BaseModel):
    text: str = Field(default="", max_length=MAX_TEXT_CHARS)
    selection: str = Field(default="", max_length=MAX_SELECTION_CHARS)
    paragraph: str = Field(default="", max_length=MAX_SELECTION_CHARS)
    page_url: str = Field(default="", max_length=MAX_TEXT_CHARS)
    button: Button | None = None
    concept_id: int | None = Field(default=None, gt=0)
    # The tutor check turn this text answers; the text is then graded, not sent as a question.
    check_turn_id: int | None = Field(default=None, gt=0)

    @field_validator("paragraph", mode="before")
    @classmethod
    def _strip_jsonb_unsafe(cls, paragraph: object) -> object:
        """Remove NUL and lone surrogates before pydantic checks the text: it rejects a surrogate (422)."""
        return without_jsonb_unsafe(paragraph) if isinstance(paragraph, str) else paragraph


class TurnOut(BaseModel):
    id: int
    role: str
    text: str
    selection: str
    ask_id: int | None
    ref_kind: str | None
    ref_id: int | None


class ConversationOut(BaseModel):
    id: int
    mode: str
    page_url: str
    page_title: str
    turns: list[TurnOut]


@router.post(
    "/conversations",
    status_code=201,
    response_model=ConversationOut,
)
def start_assistant(body: StartIn, ctx: Caller, conn: Conn) -> ConversationOut:
    """Open a conversation for one mode on the page the caller is reading."""
    with conn.transaction():
        conversation_id = start_conversation(
            conn, ctx.user_id, body.mode, body.page_url, body.page_title
        )
        return _out(get_conversation(conn, ctx.user_id, conversation_id))


@router.get(
    "/conversations/{conversation_id}",
    response_model=ConversationOut,
    responses={404: {"description": "no conversation with this id for the caller"}},
)
def get_assistant(conversation_id: int, ctx: Caller, conn: Conn) -> ConversationOut:
    """One conversation of the caller with its turns. 404 for a missing one and for another user's."""
    try:
        return _out(get_conversation(conn, ctx.user_id, conversation_id))
    except ConversationNotFound as exc:
        raise HTTPException(status_code=404, detail="conversation not found") from exc


@router.post(
    "/conversations/{conversation_id}/turns",
    response_model=ConversationOut,
    responses={
        404: {
            "description": "no conversation, button target or check turn with this id for the caller"
        },
        409: {"description": "the check turn already has an answer that is pending or graded"},
        422: {
            "description": "a button turn without the concept it needs, or a check answer "
            "with a button or blank text"
        },
    },
)
def post_assistant_turn(
    conversation_id: int, body: TurnIn, ctx: Caller, conn: Conn, cfg: Cfg
) -> ConversationOut:
    """Store the caller's turn; a button turn creates its study object and records it.

    A turn with `check_turn_id` answers that tutor check: its text is graded, and the conversation
    gets the verdict when the grade is applied.
    """
    turn = TurnInput(
        text=body.text,
        selection=body.selection,
        paragraph=body.paragraph,
        page_url=body.page_url,
        button=body.button,
        concept_id=body.concept_id,
        check_turn_id=body.check_turn_id,
    )
    try:
        with conn.transaction():
            post_turn(
                conn,
                ctx.user_id,
                conversation_id,
                turn,
                datetime.now(UTC),
                _limits(cfg),
            )
            return _out(get_conversation(conn, ctx.user_id, conversation_id))
    except ConversationNotFound as exc:
        raise HTTPException(status_code=404, detail="conversation not found") from exc
    except ButtonTargetMissing as exc:
        raise HTTPException(status_code=404, detail="button target not found") from exc
    except CheckTurnNotFound as exc:
        raise HTTPException(status_code=404, detail="check turn not found") from exc
    except CheckAlreadyAnswered as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _limits(cfg: Config) -> AssistantLimits:
    """The study config values the assistant reads; a missing key raises ConfigError."""
    return AssistantLimits(
        selection_max_chars=int(cfg.get("study", "selection_max_chars")),
        calibration_max_questions=int(cfg.get("study", "calibration_max_questions")),
        calibration_minutes=int(cfg.get("study", "calibration_minutes")),
        history_turns=int(cfg.get("study", "assistant_history_turns")),
    )


def _out(conversation: Conversation) -> ConversationOut:
    return ConversationOut(
        id=conversation.id,
        mode=conversation.mode,
        page_url=conversation.page_url,
        page_title=conversation.page_title,
        turns=[
            TurnOut(
                id=turn.id,
                role=turn.role,
                text=turn.text,
                selection=turn.selection,
                ask_id=turn.ask_id,
                ref_kind=turn.ref_kind,
                ref_id=turn.ref_id,
            )
            for turn in conversation.turns
        ],
    )
