"""Job routes: the caller enqueues jobs, the worker leases, reports a topic, or fails them.

Plain HTTP, no SSE: the worker polls `GET /jobs/next`, which answers 204 when nothing is queued.
The model only picks the topic; whether the caller knows it is computed here from the caller's marks.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

from kata_core.api.deps import (
    Conn,
    current_user,
    get_cfg,
    get_registry,
    machine_or_user,
)
from kata_core.auth.service import AuthContext, UserContext
from kata_core.config import Config
from kata_core.jobs.queue import (
    DEFAULT_KIND,
    cancel,
    claim_next,
    complete,
    enqueue,
    extend_lease,
    fail,
    get_job,
    has_cancelled_match_job,
    scheduled_job,
    store_output,
    topic_row,
)
from kata_core.graph.job_kinds import SCAN_GRAPH_KIND
from kata_core.jobs.runner import Registry, run_output_hook
from kata_core.modelhost import spec as modelhost_spec
from kata_core.planning.job_kinds import SOURCE_READ_KIND
from kata_core.quiz.job_kinds import QUIZ_FETCH_KIND, QUIZ_GENERATE_KIND
from kata_core.reader.job_kinds import READER_EXTRACT_KIND
from kata_core.relay.service import RELAY_CLOUD_KIND, RELAY_KIND
from kata_core.jobs.failure import FailureCode, ProviderOutcome
from kata_core.storage.marks import is_known
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.study.asks import STUDY_ASK_KIND
from kata_core.trainer.job_kinds import (
    COURSE_GENERATE_KIND,
    COURSE_PUBLISH_KIND,
    COURSE_UNPUBLISH_KIND,
)

router = APIRouter(prefix="/jobs")

# Kinds only the core or the worker queues. Their output is written to shared tables (the quiz cache,
# courses), so an interactive user may not enqueue them. modelhost.* stays open: the extension
# queues those for its own user and the payload allow-list checks them at enqueue.
WORKER_ONLY_KINDS = frozenset(
    {
        COURSE_GENERATE_KIND,
        COURSE_PUBLISH_KIND,
        COURSE_UNPUBLISH_KIND,
        QUIZ_FETCH_KIND,
        QUIZ_GENERATE_KIND,
        READER_EXTRACT_KIND,
        RELAY_KIND,
        RELAY_CLOUD_KIND,
        SOURCE_READ_KIND,
        STUDY_ASK_KIND,
    }
)

# Kinds that answer an identical payload with the job already queued, leased or done: the hook only
# adds rows, so a second read of an unchanged page part would add the model's new names beside the old.
REUSED_KINDS = frozenset({SCAN_GRAPH_KIND})

Caller = Annotated[UserContext, Depends(current_user)]
# Worker routes: a machine token passes (it leases and reports across users), an interactive token is scoped to its user.
WorkerCaller = Annotated[AuthContext, Depends(machine_or_user("jobs.pull"))]
ResultCaller = Annotated[AuthContext, Depends(machine_or_user("jobs.result"))]
OutputCaller = Annotated[AuthContext, Depends(machine_or_user("jobs.output"))]
FailCaller = Annotated[AuthContext, Depends(machine_or_user("jobs.fail"))]
# The `lease_expires_at` the worker got from /jobs/next; when sent, a call on a re-leased job is a 404.
LeaseQuery = Annotated[datetime | None, Query(alias="lease_expires_at")]


class EnqueueRequest(BaseModel):
    payload: str
    kind: str = DEFAULT_KIND


class EnqueueResponse(BaseModel):
    id: int


class ClaimResponse(BaseModel):
    id: int
    # The job's owner: a worker runs the job on this user's behalf (see the worker's user_context).
    user_id: int
    payload: str
    kind: str
    # Echo it on /result, /output and /fail to pin the call to this lease.
    lease_expires_at: datetime | None = None


class ResultRequest(BaseModel):
    category: str
    topic: str


class OutputRequest(BaseModel):
    output: dict[str, Any]


class JobFailRequest(BaseModel):
    # the reason code stored as the job output; None stores nothing
    error: FailureCode | None = None
    # per-provider outcomes stored beside the code as output `detail`; at most 8 entries
    detail: list[ProviderOutcome] | None = Field(default=None, max_length=8)


class TopicRef(BaseModel):
    id: int
    category: str
    label: str


class JobStatusResponse(BaseModel):
    status: str
    topic: TopicRef | None
    known: bool | None  # noqa: V107 - serialised to JSON by FastAPI, no code reads it
    output: dict[str, Any] | None = None  # the stored output, null until /output sets it


def _topic_ref(conn: psycopg.Connection[Any], topic_id: int) -> TopicRef:
    row = topic_row(conn, topic_id)
    if row is None:
        raise RuntimeError(f"topic {topic_id} missing after ensure_topic")
    return TopicRef(id=int(row[0]), category=str(row[1]), label=str(row[2]))


@router.post(
    "",
    response_model=EnqueueResponse,
    responses={422: {"description": "a modelhost kind whose payload its allow-list refuses"}},
)
def create_job(body: EnqueueRequest, ctx: Caller, conn: Conn) -> EnqueueResponse:
    """Queue a job of `kind` (tag when none) for the caller.

    403 when the kind is worker-only (its output is written to shared tables); nothing is queued.
    422 when a modelhost kind has a payload its allow-list refuses; nothing is queued.
    """
    if body.kind in WORKER_ONLY_KINDS:
        raise HTTPException(status_code=403, detail="kind is worker-only")
    if body.kind in modelhost_spec.KINDS:
        try:
            modelhost_spec.validate_payload(body.kind, body.payload)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    if body.kind in REUSED_KINDS:
        job_id = scheduled_job(conn, ctx.user_id, body.payload, body.kind)
        if job_id is not None and not has_cancelled_match_job(conn, ctx.user_id, job_id):
            return EnqueueResponse(id=job_id)
    return EnqueueResponse(id=enqueue(conn, ctx.user_id, body.payload, kind=body.kind))


def _lease_by_kind(cfg: Config) -> dict[str, int]:
    """The per-kind lease lengths `claim_next` and the lease renewal both use."""
    return {SOURCE_READ_KIND: int(cfg.get("jobs", "source_read_lease_seconds"))}


class RenewResponse(BaseModel):
    lease_expires_at: datetime


@router.post(
    "/{job_id}/lease",
    response_model=RenewResponse,
    responses={
        404: {"description": "job not found, not leased by the caller, or its lease expired"}
    },
)
def renew_lease(
    job_id: int,
    ctx: ResultCaller,
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
    lease: LeaseQuery = None,
) -> RenewResponse:
    """Restart the lease of a job the caller leased, for a multi-part job between its parts.

    Returns the new `lease_expires_at`, which the worker echoes on its next call. 404 when the job is
    not the caller's, not leased, or its lease already expired (the job then goes to the next claim).
    """
    expires = extend_lease(
        conn,
        job_id,
        ctx.user_id,
        datetime.now(UTC),
        int(cfg.get("jobs", "lease_seconds")),
        _lease_by_kind(cfg),
        lease,
    )
    # Commit the new expiry at once, so the worker's next call sees the lease it was given.
    conn.commit()
    if expires is None:
        raise HTTPException(status_code=404, detail="job not found or not leased")
    return RenewResponse(lease_expires_at=expires)


@router.get(
    "/next",
    response_model=ClaimResponse,
    responses={204: {"description": "none queued"}},
    description=(
        "Lease the caller's oldest claimable job of the `?kind=` kinds (tag when none). "
        "204 when none.\n\n"
        "relay.chat and relay.cloud calls are leased by /relay/next only: they are left out here. "
        "A 204 means nothing queued for the requested kinds."
    ),
)
def next_job(
    ctx: WorkerCaller,
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
    kind: Annotated[list[str] | None, Query()] = None,
) -> ClaimResponse | Response:
    """Lease the caller's oldest claimable job of the `?kind=` kinds (tag when none). 204 when none.

    relay.chat and relay.cloud calls are leased by /relay/next only: they are left out here.
    """
    lease_seconds = int(cfg.get("jobs", "lease_seconds"))
    max_attempts = int(cfg.get("jobs", "max_attempts"))
    requested = tuple(kind) if kind else (DEFAULT_KIND,)
    kinds = tuple(k for k in requested if k not in (RELAY_KIND, RELAY_CLOUD_KIND))
    if not kinds:
        return Response(status_code=204)
    job = claim_next(
        conn,
        ctx.user_id,
        datetime.now(UTC),
        lease_seconds,
        kinds,
        max_attempts,
        lease_seconds_by_kind=_lease_by_kind(cfg),
    )
    # Commit the lease before the response starts: the worker may call /result at once,
    # and a commit that runs after the response can leave that call seeing no lease (404).
    conn.commit()
    if job is None:
        return Response(status_code=204)
    return ClaimResponse(
        id=job.id,
        user_id=job.user_id,
        payload=job.payload,
        kind=job.kind,
        lease_expires_at=job.lease_expires_at,
    )


@router.post(
    "/{job_id}/result",
    status_code=204,
    responses={404: {"description": "job not found or not leased by the caller"}},
)
def report_result(
    job_id: int, body: ResultRequest, ctx: ResultCaller, conn: Conn, lease: LeaseQuery = None
) -> Response:
    """Complete a job the caller leased, with a shared topic for `category` and `topic`.

    The topic is created when missing. 404 when the job is not the caller's or not leased.
    """
    category_id = ensure_category(conn, body.category)
    topic_id = ensure_topic(conn, category_id, body.topic, owner_user_id=None)
    if not complete(conn, job_id, ctx.user_id, topic_id, lease):
        # Undo the topic insert here: do not rely on the dependency rolling back on error.
        conn.rollback()
        raise HTTPException(status_code=404, detail="job not found or not leased")
    return Response(status_code=204)


PARSE_ERROR = "parse_error"


def _fail_with_parse_error(
    conn: psycopg.Connection[Any],
    job_id: int,
    user_id: int | None,
    lease: datetime | None,
) -> None:
    """Store the parse_error code as the output of a leased job, mark it failed, commit. Call after rollback."""
    store_output(conn, job_id, user_id, {"error": PARSE_ERROR}, lease)
    fail(conn, job_id, user_id, lease)
    conn.commit()


@router.post(
    "/{job_id}/output",
    status_code=204,
    responses={
        404: {"description": "job not found or not leased by the caller"},
        413: {"description": "output above [jobs] max_output_bytes"},
        422: {"description": "the job kind has no output hook (nothing stored)"},
    },
)
def report_output(
    job_id: int,
    body: OutputRequest,
    ctx: OutputCaller,
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
    registry: Annotated[Registry, Depends(get_registry)],
    lease: LeaseQuery = None,
) -> Response:
    """Store the output of a job the caller leased, run its kind's output hook, then mark the job done, in one tx.

    413 above `[jobs] max_output_bytes`. 404 when the job is not the caller's or not leased.
    422 when its kind has no output hook (nothing is stored). 422 when the hook rejects the reply
    (ValueError or TypeError): nothing is stored and the job is marked failed. 422 when Postgres cannot store
    the output (psycopg DataError): the job is marked failed and the detail holds none of the output text.
    """
    max_bytes = int(cfg.get("jobs", "max_output_bytes"))
    if len(json.dumps(body.output).encode()) > max_bytes:
        raise HTTPException(status_code=413, detail="output too large")
    try:
        job = store_output(conn, job_id, ctx.user_id, body.output, lease)
    except psycopg.DataError as exc:
        # Postgres cannot store the reply (a NUL or a lone surrogate in a string): fail the job, never leak the text.
        conn.rollback()
        _fail_with_parse_error(conn, job_id, ctx.user_id, lease)
        raise HTTPException(status_code=422, detail="output cannot be stored") from exc
    if job is None:
        conn.rollback()
        raise HTTPException(status_code=404, detail="job not found or not leased")
    if job.kind not in registry.output_hooks:
        conn.rollback()
        _fail_with_parse_error(conn, job_id, ctx.user_id, lease)
        raise HTTPException(status_code=422, detail=f"no output hook for job kind {job.kind}")
    try:
        run_output_hook(conn, registry, job, body.output)
    except (ValueError, TypeError, LookupError) as exc:
        # A LookupError is a course deleted mid-job: fail it here, not on lease expiry.
        # Reject the reply: drop the stored output, mark the job failed with parse_error, commit, then 422.
        conn.rollback()
        _fail_with_parse_error(conn, job_id, ctx.user_id, lease)
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    # The hook ran on a leased job: finish it, or the lease runs out and the worker repeats the call.
    if not complete(conn, job_id, ctx.user_id, None, lease):
        conn.rollback()
        raise HTTPException(status_code=404, detail="job not found or not leased")
    return Response(status_code=204)


@router.post(
    "/{job_id}/fail",
    status_code=204,
    responses={
        404: {"description": "job not found or not leased by the caller"},
        422: {
            "description": (
                "an unknown error code, more than 8 detail entries, a bad provider "
                "or an outcome outside FailureOutcome"
            )
        },
    },
    description=(
        "Mark a job the caller leased as failed; a `error` code is stored first as the output "
        '`{"error": code}`.\n\n'
        "The optional detail holds at most 8 entries, stored beside the code. "
        "404 when the job is not the caller's or not leased. 422 for a code outside the fixed set."
    ),
)
def report_failure(
    job_id: int,
    ctx: FailCaller,
    conn: Conn,
    body: JobFailRequest | None = None,
    lease: LeaseQuery = None,
) -> Response:
    """Mark a job the caller leased as failed; a `error` code is stored first as the output `{"error": code}`.

    404 when the job is not the caller's or not leased. 422 for a code outside the fixed set.
    """
    if body is not None and (body.error is not None or body.detail is not None):
        output: dict[str, Any] = {}
        if body.error is not None:
            output["error"] = body.error
        if body.detail is not None:
            output["detail"] = [entry.model_dump(exclude_none=True) for entry in body.detail]
        if store_output(conn, job_id, ctx.user_id, output, lease) is None:
            conn.rollback()
            raise HTTPException(status_code=404, detail="job not found or not leased")
    if not fail(conn, job_id, ctx.user_id, lease):
        conn.rollback()
        raise HTTPException(status_code=404, detail="job not found or not leased")
    return Response(status_code=204)


@router.post(
    "/{job_id}/cancel",
    status_code=204,
    responses={404: {"description": "job not found or not the caller's"}},
)
def cancel_job(job_id: int, ctx: Caller, conn: Conn) -> Response:
    """Cancel the caller's queued or leased job: it fails with the cancelled code and is never claimed.

    204 also when the job is already done or failed (nothing changes). 404 for other users' or missing jobs.
    """
    if get_job(conn, job_id, ctx.user_id) is None:
        raise HTTPException(status_code=404, detail="job not found")
    cancel(conn, job_id, ctx.user_id)
    return Response(status_code=204)


@router.get(
    "/{job_id}",
    response_model=JobStatusResponse,
    responses={404: {"description": "job not found"}},
)
def job_status(job_id: int, ctx: Caller, conn: Conn) -> JobStatusResponse:
    """Status of the caller's job. `known` is computed from the caller's marks. 404 for other users' jobs."""
    job = get_job(conn, job_id, ctx.user_id)
    if job is None:
        raise HTTPException(status_code=404, detail="job not found")
    if job.result_topic_id is None:
        return JobStatusResponse(status=job.status, topic=None, known=None, output=job.output)
    return JobStatusResponse(
        status=job.status,
        topic=_topic_ref(conn, job.result_topic_id),
        known=is_known(conn, ctx.user_id, job.result_topic_id),
        output=job.output,
    )
