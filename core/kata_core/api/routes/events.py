"""Event routes: POST /v1/events ingests a batch and piggybacks the caller's pending messages;
GET /v1/messages delivers them on their own.

The user comes from the interactive token (`current_user`); a machine token ingests for the user
named by the body's `user_sub`, and the device id is never set. Never taken from the query.
One bad event is reported in `results` with its reason; it never fails the batch.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from kata_core.api.deps import APP_STATE_LOCK, Conn, current_user, machine_or_user
from kata_core.auth.service import AuthContext, UserContext
from kata_core.config import Config
from kata_core.delivery.messages import Message, deliver_pending, enqueue_decisions
from kata_core.events.envelope import Rejection, validate
from kata_core.events.store import ingest
from kata_core.policy.engine import EventKind, Policy
from kata_core.storage.users import user_id_by_sub

router = APIRouter()

Caller = Annotated[UserContext, Depends(current_user)]
# A device batch: an interactive token ingests for its own user; a machine token names the user by `user_sub`.
IngestCaller = Annotated[AuthContext, Depends(machine_or_user("events.ingest"))]

MAX_EVENTS_PER_BATCH = 100
TERMINAL_ERROR_TYPE = "terminal.error"


class EventsIn(BaseModel):
    events: list[Any] = Field(max_length=MAX_EVENTS_PER_BATCH)
    # Machine token only: the OIDC subject of the user the batch is for. Refused from interactive tokens.
    user_sub: str | None = None


class EventResultOut(BaseModel):
    event_id: str | None
    status: Literal["accepted", "duplicate", "rejected"]
    reason: str | None = None


class MessageOut(BaseModel):
    id: int
    kind: str
    body: dict[str, Any]
    created_at: str


class EventsOut(BaseModel):
    results: list[EventResultOut]
    messages: list[MessageOut]


class MessagesOut(BaseModel):
    messages: list[MessageOut]


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _clock(request: Request) -> Callable[[], datetime]:
    """`app.state.clock` when set (tests freeze time there), else the real UTC clock."""
    clock: Callable[[], datetime] | None = getattr(request.app.state, "clock", None)
    return clock if clock is not None else _utc_now


def _policy(request: Request) -> Policy:
    """The app's one Policy, created on first use and cached on `app.state`."""
    with APP_STATE_LOCK:  # sync routes share a threadpool: two first requests must not build two
        policy: Policy | None = getattr(request.app.state, "policy", None)
        if policy is None:
            cfg: Config = request.app.state.cfg
            policy = Policy.from_config(cfg, _clock(request))
            request.app.state.policy = policy
        return policy


def _event_kind(event_type: str) -> EventKind:
    """Kinds reaching here passed `validate`: only terminal.* and editor.* types."""
    return "error" if event_type == TERMINAL_ERROR_TYPE else "ok"


def _raw_event_id(raw: Any) -> str | None:
    if isinstance(raw, Mapping) and isinstance(raw.get("event_id"), str):
        return str(raw["event_id"])
    return None


def _message_out(message: Message) -> MessageOut:
    return MessageOut(
        id=message.id,
        kind=message.kind,
        body=message.body,
        created_at=message.created_at.isoformat(),
    )


def _batch_user(conn: psycopg.Connection[Any], ctx: AuthContext, user_sub: str | None) -> int:
    """The user a batch is for: the interactive caller's own user, or for a machine the user
    whose OIDC subject is `user_sub`. Decided before any write, so a refusal writes nothing.

    422 when `user_sub` is sent by an interactive token or missing from a machine one; 404 when no user has it.
    """
    if ctx.user_id is not None:
        if user_sub is not None:
            raise HTTPException(
                status_code=422, detail="user_sub is only accepted from a machine token"
            )
        return ctx.user_id
    if user_sub is None:
        raise HTTPException(status_code=422, detail="user_sub is required from a machine token")
    user_id = user_id_by_sub(conn, user_sub)
    if user_id is None:
        raise HTTPException(status_code=404, detail="no user for user_sub")
    return user_id


@router.post(
    "/v1/events",
    response_model=EventsOut,
    response_model_exclude_unset=True,
    responses={
        422: {
            "description": (
                "more than 100 events, body not in that shape, `user_sub` sent by an "
                "interactive token, or `user_sub` missing from a machine token"
            )
        },
        404: {"description": "machine token names a `user_sub` that no user has"},
    },
    description=(
        "Ingest one batch for the caller's user (a machine token names it by `user_sub`). Only "
        "accepted events reach the policy; its decisions are queued, then the user's pending messages "
        "are delivered in this response. A bad event is reported in `results` and never fails the "
        "batch. At most 100 events per batch. `reason` is only sent for rejected events, so accepted "
        "results omit it."
    ),
)
def post_events(request: Request, ctx: IngestCaller, conn: Conn, body: EventsIn) -> EventsOut:
    """Ingest one batch for the caller's user (a machine token names it by `user_sub`). Only
    accepted events reach the policy; its decisions are queued, then the user's pending messages
    are delivered in this response.

    `reason` is only sent for rejected events (`exclude_unset`), so accepted results omit it.
    """
    user_id = _batch_user(conn, ctx, body.user_sub)
    now = _clock(request)()
    policy = _policy(request)
    results: list[EventResultOut] = []
    for raw in body.events:
        checked = validate(raw, now)
        if isinstance(checked, Rejection):
            results.append(
                EventResultOut(
                    event_id=_raw_event_id(raw), status="rejected", reason=checked.reason
                )
            )
            continue
        outcome = ingest(conn, user_id, checked, now)
        results.append(EventResultOut(event_id=checked.event_id, status=outcome))
        if outcome == "accepted":
            decisions = policy.observe(str(user_id), _event_kind(checked.type), checked.occurred_at)
            enqueue_decisions(conn, decisions, now)
    messages = deliver_pending(conn, user_id, now)
    return EventsOut(results=results, messages=[_message_out(m) for m in messages])


@router.get(
    "/v1/messages",
    response_model=MessagesOut,
    description=(
        "Deliver and return the caller's pending messages, oldest first. Each is returned once. "
        "At most 50 per response."
    ),
)
def get_messages(request: Request, ctx: Caller, conn: Conn) -> MessagesOut:
    """Deliver and return the caller's pending messages, oldest first. Each is returned once."""
    messages = deliver_pending(conn, ctx.user_id, _clock(request)())
    return MessagesOut(messages=[_message_out(m) for m in messages])
