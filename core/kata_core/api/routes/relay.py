"""Relay routes: a worker queues a local-model call for a user and polls its answer; the add-on leases,
answers or fails that call.

The two sides hold different token kinds and never share a route: the worker's machine token passes
only the worker routes (`machine_only`), the add-on's interactive user token only the add-on routes
(`current_user`). The next response carries the chat request and nothing else about the server.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel

from kata_core.api.deps import Conn, current_user, get_cfg, machine_only
from kata_core.auth.service import AuthContext, UserContext
from kata_core.config import Config
from kata_core.relay.service import (
    FailureReason,
    RelayRefused,
    enqueue_call,
    poll,
    polled_recently,
    post_failure,
    post_result,
    record_poll,
    take_next,
)

router = APIRouter(prefix="/relay")

WorkerCaller = Annotated[AuthContext, Depends(machine_only())]
AddonCaller = Annotated[UserContext, Depends(current_user)]
# The `lease_expires_at` the add-on got from /relay/next: a call on a call re-leased to another worker is a 409.
LeaseQuery = Annotated[datetime, Query(alias="lease_expires_at")]


class CallRequest(BaseModel):
    user_id: int
    request: str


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


class PresenceResponse(BaseModel):
    polled_recently: bool


class AnswerRequest(BaseModel):
    answer: str


class FailRequest(BaseModel):
    reason: FailureReason


@router.post("/calls", response_model=CallResponse)
def create_call(
    body: CallRequest, ctx: WorkerCaller, conn: Conn, cfg: Annotated[Config, Depends(get_cfg)]
) -> CallResponse:
    """Queue `request` as a relay call of `user_id`. 413 when the request is over `[relay] max_request_bytes`."""
    try:
        job_id = enqueue_call(conn, body.user_id, body.request, cfg=cfg)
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
    ctx: AddonCaller, conn: Conn, cfg: Annotated[Config, Depends(get_cfg)]
) -> NextResponse | Response:
    """Lease the oldest relay call of the caller for the add-on. 204 when none is waiting."""
    now = datetime.now(UTC)
    record_poll(ctx.user_id, now)
    job = take_next(conn, ctx.user_id, now, cfg=cfg)
    # Commit the lease before the response starts, as /jobs/next does: the add-on may answer at once.
    conn.commit()
    if job is None:
        return Response(status_code=204)
    return NextResponse(id=job.id, lease_expires_at=job.lease_expires_at, request=job.payload)


@router.get("/presence", response_model=PresenceResponse)
def presence(
    user_id: Annotated[int, Query()], ctx: WorkerCaller, cfg: Annotated[Config, Depends(get_cfg)]
) -> PresenceResponse:
    """Whether the add-on of `user_id` polled /relay/next within `[relay] presence_window_seconds`.
    The poll times live in process memory: after a core restart this reads false until the next poll."""
    return PresenceResponse(
        polled_recently=polled_recently(user_id, datetime.now(UTC), cfg=cfg)
    )


@router.post("/{job_id}/result", status_code=204)
def post_answer(
    job_id: int,
    body: AnswerRequest,
    ctx: AddonCaller,
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
    lease: LeaseQuery,
) -> Response:
    """Store the answer of a call the caller leased. 413 over `[relay] max_answer_bytes`.
    409 when the call is not leased under `lease` by the caller, or is already answered."""
    try:
        stored = post_result(conn, job_id, ctx.user_id, body.answer, lease, cfg=cfg)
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
