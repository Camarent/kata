"""Relay routes: a worker queues a local-model call for a user and polls its answer; the add-on leases,
answers or fails that call.

The two sides hold different token kinds and never share a route: the worker's machine token passes
only the worker routes (`machine_only`), the add-on's interactive user token only the add-on routes
(`current_user`). The next response carries the chat request and nothing else about the server.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ValidationError, model_validator

from kata_core.api.deps import Conn, current_user, get_cfg, machine_only
from kata_core.auth.service import AuthContext, UserContext
from kata_core.config import Config
from kata_core.relay.compat import normalise_answer, render_chat_body, render_messages_body
from kata_core.relay.contract import NeutralRequest, NeutralResult, Target
from kata_core.relay.service import (
    RELAY_CLOUD_KIND,
    RELAY_KIND,
    RELAY_TARGET_KINDS,
    FailureReason,
    RelayKind,
    RelayRefused,
    enqueue_call,
    poll,
    polled_recently,
    post_failure,
    post_neutral_result,
    record_poll,
    take_next,
)

router = APIRouter(prefix="/relay")

# The engine target a queue kind was leased for: the inverse of RELAY_TARGET_KINDS.
RELAY_TARGET_BY_KIND: dict[str, Target] = {
    kind: target for target, kind in RELAY_TARGET_KINDS.items()
}

# The chat body an old add-on reads for each queue kind, when a contract v2 request is leased to it.
RENDER_BY_KIND: dict[str, Callable[[NeutralRequest], str]] = {
    RELAY_KIND: render_chat_body,
    RELAY_CLOUD_KIND: render_messages_body,
}

WorkerCaller = Annotated[AuthContext, Depends(machine_only())]
AddonCaller = Annotated[UserContext, Depends(current_user)]
# The `lease_expires_at` the add-on got from /relay/next: a call on a call re-leased to another worker is a 409.
LeaseQuery = Annotated[datetime, Query(alias="lease_expires_at")]


class CallRequest(BaseModel):
    """A queued call. Old form: `request` is the chat text and `kind` picks the queue. Contract v2: `target`
    is set and `request` is a NeutralRequest for that same target; `kind`, when sent, must agree."""

    user_id: int
    request: str | NeutralRequest
    kind: RelayKind | None = None
    target: Target | None = None


class CallResponse(BaseModel):
    id: int


class CallStatusResponse(BaseModel):
    status: str
    output: dict[str, Any] | None = None


class NextResponse(BaseModel):
    id: int
    # Echo it on /relay/{id}/result and /relay/{id}/fail to pin the answer to this lease.
    lease_expires_at: datetime | None
    request: str
    # The job kind the lease was taken under: the queue's own value, one of the two relay kinds.
    kind: str
    # The engine target of a `?target=` (format=2) poll; None for a `?kind=` poll.
    target: Target | None = None


class PresenceResponse(BaseModel):
    polled_recently: bool


class AnswerRequest(BaseModel):
    """Exactly one of `answer` (the old raw text) and `result` (contract v2) is set."""

    answer: str | None = None
    result: NeutralResult | None = None

    @model_validator(mode="after")
    def _exactly_one_answer(self) -> AnswerRequest:
        if (self.answer is None) == (self.result is None):
            raise ValueError("send exactly one of answer or result")
        return self


class FailRequest(BaseModel):
    reason: FailureReason


def _call_kind_and_payload(body: CallRequest) -> tuple[RelayKind, str]:
    """The queue kind and stored payload of a call. 422 when `kind` and `target` disagree or the
    request is not a NeutralRequest for `target`."""
    if body.target is None:
        if not isinstance(body.request, str):
            raise HTTPException(status_code=422, detail="request must be text without a target")
        return body.kind or RELAY_KIND, body.request
    kind = RELAY_TARGET_KINDS[body.target]
    if body.kind is not None and body.kind != kind:
        raise HTTPException(status_code=422, detail=f"kind {body.kind} does not match target")
    if not isinstance(body.request, NeutralRequest) or body.request.target != body.target:
        raise HTTPException(status_code=422, detail="request must be a NeutralRequest for target")
    return kind, body.request.model_dump_json()


@router.post("/calls", response_model=CallResponse)
def create_call(
    body: CallRequest, ctx: WorkerCaller, conn: Conn, cfg: Annotated[Config, Depends(get_cfg)]
) -> CallResponse:
    """Queue `request` as a relay call of `user_id`. 413 when the request is over `[relay] max_request_bytes`.
    422 when `kind` and `target` disagree, or a `target` call's request is not a NeutralRequest for it."""
    kind, payload = _call_kind_and_payload(body)
    try:
        job_id = enqueue_call(conn, body.user_id, payload, cfg=cfg, kind=kind)
    except RelayRefused as exc:
        conn.rollback()
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    return CallResponse(id=job_id)


@router.get("/calls/{job_id}", response_model=CallStatusResponse)
def get_call(
    job_id: int, user_id: Annotated[int, Query()], ctx: WorkerCaller, conn: Conn
) -> CallStatusResponse:
    """Status and output of relay call `job_id` of `user_id`. 404 when it is missing."""
    job = poll(conn, job_id, user_id)
    if job is None:
        raise HTTPException(status_code=404, detail="relay call not found")
    return CallStatusResponse(status=job.status, output=job.output)


@router.get("/next", response_model=NextResponse, responses={204: {"description": "none queued"}})
def next_call(
    ctx: AddonCaller,
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
    kind: Annotated[list[RelayKind] | None, Query()] = None,
    target: Annotated[list[Target] | None, Query()] = None,
    format_: Annotated[int | None, Query(alias="format")] = None,
) -> NextResponse | Response:
    """Lease the oldest relay call of the caller of the `?kind=` kinds (relay.chat when none). 204 when none is waiting.

    `?target=` (repeatable, with `format=2`) asks by engine target instead: each target maps to its queue kind,
    and the response names the target. Each asked kind records a poll, so presence is per kind: an add-on that
    asks for relay.chat only never makes the cloud look present. 422 for `?kind=` with `?target=`, or for
    `?target=` without `format=2` (and the reverse).

    Without `format=2` a contract v2 request is rendered into the body the old add-on reads (see
    `render_chat_body`, `render_messages_body`); any other payload is returned unchanged.
    """
    if target and kind:
        raise HTTPException(status_code=422, detail="ask by kind or by target, not both")
    if bool(target) != (format_ is not None) or format_ not in (None, 2):
        raise HTTPException(status_code=422, detail="?target= needs format=2, and only that")
    kinds: tuple[RelayKind, ...]
    if target:
        kinds = tuple(RELAY_TARGET_KINDS[asked] for asked in target)
    else:
        kinds = tuple(kind) if kind else (RELAY_KIND,)
    now = datetime.now(UTC)
    for polled in kinds:
        record_poll(ctx.user_id, now, polled)
    job = take_next(conn, ctx.user_id, now, cfg=cfg, kinds=kinds)
    # Commit the lease before the response starts, as /jobs/next does: the add-on may answer at once.
    conn.commit()
    if job is None:
        return Response(status_code=204)
    return NextResponse(
        id=job.id,
        lease_expires_at=job.lease_expires_at,
        request=job.payload if format_ == 2 else _render_for_old_client(job.kind, job.payload),
        kind=job.kind,
        target=RELAY_TARGET_BY_KIND[job.kind] if target else None,
    )


@router.get("/presence", response_model=PresenceResponse)
def presence(
    user_id: Annotated[int, Query()],
    ctx: WorkerCaller,
    cfg: Annotated[Config, Depends(get_cfg)],
    kind: Annotated[RelayKind, Query()] = RELAY_KIND,
) -> PresenceResponse:
    """Whether the add-on of `user_id` polled `?kind=` (relay.chat by default) /relay/next within `[relay] presence_window_seconds`.
    The poll times live in process memory: after a core restart this reads false until the next poll."""
    return PresenceResponse(
        polled_recently=polled_recently(user_id, datetime.now(UTC), cfg=cfg, kind=kind)
    )


def _render_for_old_client(kind: str, payload: str) -> str:
    """The chat body of a contract v2 request leased under `kind`; a payload that is not one passes unchanged."""
    try:
        request = NeutralRequest.model_validate_json(payload)
    except ValidationError:
        return payload
    return RENDER_BY_KIND[kind](request)


def _store_answer(
    conn: Conn, job_id: int, user_id: int, body: AnswerRequest, lease: datetime, cfg: Config
) -> bool:
    if body.result is not None:
        return post_neutral_result(conn, job_id, user_id, body.result, lease, cfg=cfg)
    if body.answer is not None:
        job = poll(conn, job_id, user_id)
        if job is None:
            return False
        result = normalise_answer(job.kind, body.answer)
        return post_neutral_result(conn, job_id, user_id, result, lease, cfg=cfg)
    raise HTTPException(status_code=422, detail="send exactly one of answer or result")


@router.post("/{job_id}/result", status_code=204)
def post_answer(
    job_id: int,
    body: AnswerRequest,
    ctx: AddonCaller,
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
    lease: LeaseQuery,
) -> Response:
    """Store the answer of a call the caller leased: `answer` (raw text, normalised to a neutral result by the
    leased kind) or `result` (contract v2). 422 unless exactly one is sent. 413 over `[relay] max_answer_bytes`. 409 when the call is not leased under `lease`
    by the caller, or is already answered."""
    try:
        stored = _store_answer(conn, job_id, ctx.user_id, body, lease, cfg)
    except RelayRefused as exc:
        conn.rollback()
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    if not stored:
        conn.rollback()
        raise HTTPException(
            status_code=409, detail="relay call not leased by you or already answered"
        )
    return Response(status_code=204)


@router.post("/{job_id}/fail", status_code=204)
def post_call_failure(
    job_id: int, body: FailRequest, ctx: AddonCaller, conn: Conn, lease: LeaseQuery
) -> Response:
    """Mark a call the caller leased as failed with a fixed reason. 409 when the lease does not match."""
    if not post_failure(conn, job_id, ctx.user_id, body.reason, lease):
        conn.rollback()
        raise HTTPException(status_code=409, detail="relay call not leased by you")
    return Response(status_code=204)
