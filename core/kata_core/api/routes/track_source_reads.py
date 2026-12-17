"""Track source reads: POST queues a `track.source_read` job that turns one source text into area, topic and concept rows.

The user id always comes from `current_user`, never from the query, the body or the path. A track that is
missing or belongs to another user answers 404 `track not found`. A body over `SOURCE_READ_MAX_CHARS` answers 413,
a body blank after strip answers 422; no job is queued on any refusal. Every route needs the `planning` feature.
The body is untrusted page text: the worker treats it as data, never as an instruction.
"""

from __future__ import annotations

import json
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel

from kata_core.api.deps import Conn, current_user, require_feature
from kata_core.auth.service import UserContext
from kata_core.jobs.queue import enqueue
from kata_core.planning.job_kinds import SOURCE_READ_KIND
from kata_core.planning.tracks_store import get_track

SOURCE_READ_MAX_CHARS = 30_000  # characters of source text per read; longer bodies answer 413
MAX_BIGINT = 2**63 - 1  # Postgres bigint ceiling: a larger track id would raise a DB error

router = APIRouter(
    prefix="/v1/tracks/{track_id}/source-reads",
    dependencies=[Depends(require_feature("planning"))],
)

Caller = Annotated[UserContext, Depends(current_user)]
Ident = Annotated[int, Path(ge=1, le=MAX_BIGINT)]


class SourceReadIn(BaseModel):
    body: str


class SourceReadQueuedOut(BaseModel):
    job_id: int


@router.post(
    "",
    status_code=202,
    response_model=SourceReadQueuedOut,
    responses={
        404: {"description": "track not found or not the caller's"},
        413: {"description": "body over 30000 characters"},
        422: {"description": "body blank after strip"},
    },
)
def create_source_read_route(
    track_id: Ident, body: SourceReadIn, ctx: Caller, conn: Conn
) -> SourceReadQueuedOut:
    """Queue a source read for the track: 202 with the job id.

    404 when the track is missing or belongs to another user, 413 when the body is over
    `SOURCE_READ_MAX_CHARS`, 422 when it is blank after strip. Nothing is queued on a refusal.
    """
    with conn.transaction():
        if get_track(conn, ctx.user_id, track_id) is None:
            raise HTTPException(status_code=404, detail="track not found")
        if len(body.body) > SOURCE_READ_MAX_CHARS:
            raise HTTPException(
                status_code=413,
                detail=f"source body is {len(body.body)} characters, the limit is {SOURCE_READ_MAX_CHARS}",
            )
        if not body.body.strip():
            raise HTTPException(status_code=422, detail="source body is blank")
        payload = {"track_id": track_id, "body": body.body}
        job_id = enqueue(conn, ctx.user_id, json.dumps(payload), kind=SOURCE_READ_KIND)
    return SourceReadQueuedOut(job_id=job_id)
