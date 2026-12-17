"""Job usage route: a worker records the spend of a job it leased, against the job's owner.

The owner comes from the leased job row, never from the body or the path. A machine token passes
on `jobs.output`; an interactive token passes only for a job its user owns. Anything else is a 404.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn
from kata_core.api.routes.jobs import LeaseQuery, OutputCaller
from kata_core.api.routes.usage import AddonUsageIn, UsageOut
from kata_core.jobs.queue import leased_owner
from kata_core.storage.usage import add_addon_usage, add_usage, get_usage

router = APIRouter(prefix="/jobs")


class JobUsageIn(BaseModel):
    micro_usd: int = Field(ge=0)


def caller_owner_or_404(conn: Conn, job_id: int, ctx: OutputCaller, lease: LeaseQuery) -> int:
    """The owner of the leased job the caller may act on; 404 otherwise."""
    owner = leased_owner(conn, job_id, lease)
    if owner is None or (ctx.user_id is not None and ctx.user_id != owner):
        raise HTTPException(status_code=404, detail="job not found or not leased")
    return owner


@router.get(
    "/{job_id}/usage",
    response_model=UsageOut,
    responses={
        404: {
            "description": (
                "job not found, not leased, lease mismatch, "
                "or an interactive caller who does not own it"
            )
        }
    },
)
def read_job_usage(
    job_id: int, ctx: OutputCaller, conn: Conn, lease: LeaseQuery = None
) -> UsageOut:
    """The owner's spend and call count for today (UTC) for a job the caller leased.

    404 under the same rules as the POST: not leased, lease mismatch, or another user's job.
    """
    owner = caller_owner_or_404(conn, job_id, ctx, lease)
    today = datetime.now(UTC).date()
    micro_usd, calls = get_usage(conn, owner, today)
    return UsageOut(day=today.isoformat(), micro_usd=micro_usd, calls=calls)


@router.post(
    "/{job_id}/usage",
    status_code=204,
    responses={
        404: {
            "description": (
                "job not found, not leased, lease mismatch, "
                "or an interactive caller who does not own it"
            )
        },
        422: {"description": "negative or non-integer micro_usd"},
    },
)
def record_job_usage(
    job_id: int, body: JobUsageIn, ctx: OutputCaller, conn: Conn, lease: LeaseQuery = None
) -> Response:
    """Add spend to the owner's row for today (UTC) for a job the caller leased.

    404 when the job is not leased, the lease does not match, or a user caller does not own the job.
    """
    owner = caller_owner_or_404(conn, job_id, ctx, lease)
    add_usage(conn, owner, datetime.now(UTC).date(), body.micro_usd)
    return Response(status_code=204)


@router.post("/{job_id}/usage/addon", status_code=204)
def record_job_addon_usage(
    job_id: int, body: AddonUsageIn, ctx: OutputCaller, conn: Conn, lease: LeaseQuery = None
) -> Response:
    """Add the add-on's token counts to the owner's row for today (UTC), per model, for a job the caller leased.

    Advisory only. 404 under the same rules as the POST /usage: not leased, lease mismatch, or a user caller
    that does not own the job.
    """
    owner = caller_owner_or_404(conn, job_id, ctx, lease)
    add_addon_usage(
        conn,
        owner,
        datetime.now(UTC).date(),
        body.model,
        body.input_tokens,
        body.output_tokens,
        body.cache_creation_input_tokens,
        body.cache_read_input_tokens,
    )
    return Response(status_code=204)
