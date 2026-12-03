"""Job document route: the worker reads the reader document of a job it leased, by the job id alone.

The owner comes from the leased job row and the document id from that job's payload, never from the
request. A machine token passes on `jobs.output`; an interactive token passes only for a job its user
owns. A job without a document, an unleased job, another user's job or a document of another user is a 404.
"""

from __future__ import annotations

import json

from fastapi import APIRouter, HTTPException, Response

from kata_core.api.deps import Conn
from kata_core.api.routes.job_usage import caller_owner_or_404
from kata_core.api.routes.jobs import LeaseQuery, OutputCaller
from kata_core.storage.reader_documents import get_file

router = APIRouter(prefix="/jobs")


def _job_document_id(conn: Conn, job_id: int) -> int | None:
    """The `document_id` of job `job_id`'s payload, or None when the payload carries none."""
    row = conn.execute("SELECT payload FROM jobs WHERE id = %s", (job_id,)).fetchone()
    if row is None:
        return None
    try:
        data = json.loads(row[0])
    except json.JSONDecodeError:
        return None
    document_id = data.get("document_id") if isinstance(data, dict) else None
    if not isinstance(document_id, int) or isinstance(document_id, bool):
        return None
    return document_id


@router.get("/{job_id}/document/file")
def read_job_document_file(
    job_id: int, ctx: OutputCaller, conn: Conn, lease: LeaseQuery = None
) -> Response:
    """The raw bytes of the document of a job the caller leased, with its stored media type.

    404 under the same rules as the usage route, and when the job's document is gone.
    """
    owner = caller_owner_or_404(conn, job_id, ctx, lease)
    document_id = _job_document_id(conn, job_id)
    found = None if document_id is None else get_file(conn, document_id, owner)
    if found is None:
        raise HTTPException(status_code=404, detail="document not found")
    media_type, content = found
    return Response(content=content, media_type=media_type)
