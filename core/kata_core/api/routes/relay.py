"""Relay routes: a worker queues a local-model call for a user and polls its answer; the add-on leases,
answers or fails that call.

The two sides hold different token kinds and never share a route: the worker's machine token passes
only the worker routes (`machine_only`), the add-on's interactive user token only the add-on routes
(`current_user`). The next response carries the chat request and nothing else about the server.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from kata_core.api.deps import Conn, current_user, get_cfg, machine_only
from kata_core.auth.service import AuthContext, UserContext
from kata_core.config import Config
from kata_core.jobs.failure import FoundIn, SecretRule
from kata_core.model_routing import RoutingError, level_of, load_routing, resolve_chain
from kata_core.relay.contract import NeutralRequest, NeutralResult, Target
from kata_core.relay.service import (
    RELAY_KIND,
    RELAY_TARGET_KINDS,
    Attempt,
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
logger = logging.getLogger(__name__)

# The engine target a queue kind was leased for: the inverse of RELAY_TARGET_KINDS.
RELAY_TARGET_BY_KIND: dict[str, Target] = {
    kind: target for target, kind in RELAY_TARGET_KINDS.items()
}

# Most tiers one call tries: a chain is at most this long in practice, and a longer trail is refused.
MAX_ATTEMPTS = 4
# The routing table counts seconds; the route response carries milliseconds.
MS_PER_SECOND = 1000
# The log label of a call with no engine or no attempt trail.
NO_ENGINE_LABEL = "none"

# The 400 detail for a poll or answer in the removed pre-v2 form.
OLD_ADDON_DETAIL = (
    "this relay form is no longer accepted: update the add-on to poll with format=2 and ?target= "
    "and to post a neutral result"
)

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


class RouteEntry(BaseModel):
    """One tier of a call's chain, in call order: the tier name, its engine and its deadline. No model name:
    the add-on picks the model from its own settings."""

    tier: str
    engine: str
    deadline_ms: int


class RouteResponse(BaseModel):
    """The level the call runs at and the chain it runs through, with the one cloud retry backoff of the
    routing table."""

    level: Literal["quick", "strong"]
    entries: list[RouteEntry]
    cloud_retry_backoff_ms: int


class NextResponse(BaseModel):
    id: int
    # Echo it on /relay/{id}/result and /relay/{id}/fail to pin the answer to this lease.
    lease_expires_at: datetime | None
    request: str
    # The job kind the lease was taken under: the queue's own value, one of the two relay kinds.
    kind: str
    # The engine target of a `?target=` (format=2) poll; None for a `?kind=` poll.
    target: Target | None = None
    # The chain of the leased request's task class; None when the class has no chain.
    route: RouteResponse | None = None


class PresenceResponse(BaseModel):
    polled_recently: bool


class AnswerRequest(BaseModel):
    """The neutral `result` of a call. A body with the removed raw `answer` string is refused with 400."""

    result: NeutralResult
    # The tiers the add-on tried before this answer, logged by the core; never stored.
    attempts: list[Attempt] | None = Field(default=None, max_length=MAX_ATTEMPTS)

    @model_validator(mode="before")
    @classmethod
    def _refuse_raw_answer(cls, data: Any) -> Any:
        # HTTPException, not ValueError: a ValueError here would become a 422, and the add-on needs the 400.
        if isinstance(data, dict) and "answer" in data:
            raise HTTPException(status_code=400, detail=OLD_ADDON_DETAIL)
        return data


class FailRequest(BaseModel):
    # extra="forbid": a field outside this set is a 422, never stored. rule and found_in are optional, so a
    # body with only reason (the old add-on form) stays valid.
    model_config = ConfigDict(extra="forbid")

    reason: FailureReason
    rule: SecretRule | None = None
    found_in: FoundIn | None = None
    # The tiers the add-on tried before it gave up, stored beside `reason` and logged.
    attempts: list[Attempt] | None = Field(default=None, max_length=MAX_ATTEMPTS)


def _route_for(cfg: Config, payload: str) -> RouteResponse | None:
    """The level and chain of the task class of a leased NeutralRequest `payload`, with local tiers dropped
    when `local_enabled` is off. None when that class has no level or no chain in `[model_chains]`, or the
    payload is the old plain text, which names no task class."""
    try:
        task_class = NeutralRequest.model_validate_json(payload).task_class
    except ValidationError:
        return None
    try:
        routing = load_routing(cfg)
    except RoutingError as exc:
        # The poll still leases the call: an unusable table only drops the route, never fails the poll.
        logger.warning("model routing unusable, lease sent without a route: %s", exc)
        return None
    try:
        level = level_of(task_class)
        tiers = resolve_chain(routing, task_class)
    except RoutingError:
        return None
    return RouteResponse(
        level=level,
        entries=[
            RouteEntry(
                tier=tier.name,
                engine=tier.engine,
                deadline_ms=tier.deadline_seconds * MS_PER_SECOND,
            )
            for tier in tiers
        ],
        cloud_retry_backoff_ms=routing.cloud_retry_backoff_seconds * MS_PER_SECOND,
    )


def _log_trail(outcome: str, job_id: int, engine: str, attempts: list[Attempt] | None) -> None:
    """One line per answer or failure: the engine and each tier=reason. Never the prompt or the reply."""
    trail = (
        ",".join(f"{item.tier}={item.reason.value}" for item in attempts or []) or NO_ENGINE_LABEL
    )
    logger.info("relay call %s %s engine=%s attempts=%s", job_id, outcome, engine, trail)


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


@router.post(
    "/calls",
    response_model=CallResponse,
    responses={413: {"description": "request over [relay] max_request_bytes"}},
)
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


@router.get(
    "/calls/{job_id}",
    response_model=CallStatusResponse,
    responses={404: {"description": "call not found for that user"}},
)
def get_call(
    job_id: int, user_id: Annotated[int, Query()], ctx: WorkerCaller, conn: Conn
) -> CallStatusResponse:
    """Status and output of relay call `job_id` of `user_id`. 404 when it is missing."""
    job = poll(conn, job_id, user_id)
    if job is None:
        raise HTTPException(status_code=404, detail="relay call not found")
    return CallStatusResponse(status=job.status, output=job.output)


@router.get(
    "/next",
    response_model=NextResponse,
    responses={
        204: {"description": "none queued"},
        400: {"description": "format=2 missing, with a message to update the add-on"},
        422: {"description": "target missing, or target with kind"},
    },
)
def next_call(
    ctx: AddonCaller,
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
    kind: Annotated[list[RelayKind] | None, Query()] = None,
    target: Annotated[list[Target] | None, Query()] = None,
    format_: Annotated[int | None, Query(alias="format")] = None,
) -> NextResponse | Response:
    """Lease the oldest relay call of the caller of the `?target=` engine targets. 204 when none is waiting.

    `?target=` (repeatable, with `format=2`) asks by engine target: each target maps to its queue kind,
    and the response names the target. Each asked kind records a poll, so presence is per kind: an add-on that
    asks for relay.chat only never makes the cloud look present. 400 when `format=2` is missing (a `?kind=`
    or bare poll, or a `?target=` poll without it). 422 for `?kind=` with `?target=`, or for `format=2`
    without `?target=`.
    """
    if target and kind:
        raise HTTPException(status_code=422, detail="ask by kind or by target, not both")
    if format_ is None:
        raise HTTPException(status_code=400, detail=OLD_ADDON_DETAIL)
    if not target or format_ != 2:
        raise HTTPException(status_code=422, detail="?target= needs format=2, and only that")
    kinds: tuple[RelayKind, ...] = tuple(RELAY_TARGET_KINDS[asked] for asked in target)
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
        request=job.payload,
        kind=job.kind,
        target=RELAY_TARGET_BY_KIND[job.kind],
        route=_route_for(cfg, job.payload),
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


@router.post(
    "/{job_id}/result",
    status_code=204,
    responses={
        400: {
            "description": (
                "a body with the removed answer string, with a message to update the add-on"
            )
        },
        409: {"description": "call not leased to the caller under that lease, or already answered"},
        413: {"description": "answer over [relay] max_answer_bytes"},
        422: {"description": "no result key"},
    },
    description=(
        "Store the neutral `result` of a call the caller leased. 400 when the body is the removed raw "
        "`answer` string, 422 without a `result`. 413 over `[relay] max_answer_bytes`. 409 when the call "
        "is not leased under `lease` by the caller, or is already answered.\n\n"
        "The advisory usage of a v2 result is recorded for the owner's day in the same transaction."
    ),
)
def post_answer(
    job_id: int,
    body: AnswerRequest,
    ctx: AddonCaller,
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
    lease: LeaseQuery,
) -> Response:
    """Store the neutral `result` of a call the caller leased. 400 when the body is the removed raw `answer`
    string, 422 without a `result`. 413 over `[relay] max_answer_bytes`. 409 when the call is not leased under
    `lease` by the caller, or is already answered."""
    try:
        stored = post_neutral_result(conn, job_id, ctx.user_id, body.result, lease, cfg=cfg)
    except RelayRefused as exc:
        conn.rollback()
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    if not stored:
        conn.rollback()
        raise HTTPException(
            status_code=409, detail="relay call not leased by you or already answered"
        )
    _log_trail("answered", job_id, body.result.engine, body.attempts)
    return Response(status_code=204)


@router.post(
    "/{job_id}/fail",
    status_code=204,
    responses={
        409: {"description": "call not leased to the caller under that lease"},
        422: {"description": "reason outside that list"},
    },
)
def post_call_failure(
    job_id: int, body: FailRequest, ctx: AddonCaller, conn: Conn, lease: LeaseQuery
) -> Response:
    """Mark a call the caller leased as failed with a fixed reason, and store `rule` and `found_in` beside it
    when sent. 422 for a value outside the fixed sets or an extra field. 409 when the lease does not match."""
    job = poll(conn, job_id, ctx.user_id)
    if not post_failure(
        conn,
        job_id,
        ctx.user_id,
        body.reason,
        lease,
        rule=body.rule,
        found_in=body.found_in,
        attempts=body.attempts or (),
    ):
        conn.rollback()
        raise HTTPException(status_code=409, detail="relay call not leased by you")
    engine = (
        RELAY_TARGET_BY_KIND.get(job.kind, NO_ENGINE_LABEL) if job is not None else NO_ENGINE_LABEL
    )
    _log_trail(f"failed reason={body.reason.value}", job_id, engine, body.attempts)
    return Response(status_code=204)
