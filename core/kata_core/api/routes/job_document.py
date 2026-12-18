"""Job document route: the worker reads the reader document of a job it leased, by the job id alone.

The owner comes from the leased job row and the document id from that job's payload, never from the
request. A machine token passes on `jobs.output`; an interactive token passes only for a job its user
owns. A job without a document, an unleased job, another user's job or a document of another user is a 404.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response

from kata_core.api.deps import Conn
from kata_core.api.routes.job_usage import caller_owner_or_404
from kata_core.api.routes.jobs import LeaseQuery, OutputCaller
from kata_core.jobs.queue import payload_document_id
from kata_core.storage.reader_documents import get_file

router = APIRouter(prefix="/jobs")


@router.get(
    "/{job_id}/document/file",
    responses={
        404: {
            "description": (
                "job not found, not leased, lease mismatch, not the caller's, "
                "or the job has no document or it is gone"
            )
        }
    },
)
def read_job_document_file(
    job_id: int, ctx: OutputCaller, conn: Conn, lease: LeaseQuery = None
) -> Response:
    """The raw bytes of the document of a job the caller leased, with its stored media type.

    404 under the same rules as the usage route, and when the job's document is gone.
    """
    owner = caller_owner_or_404(conn, job_id, ctx, lease)
    document_id = payload_document_id(conn, job_id)
    found = None if document_id is None else get_file(conn, document_id, owner)
    if found is None:
        raise HTTPException(status_code=404, detail="document not found")
    media_type, content = found
    return Response(content=content, media_type=media_type)
