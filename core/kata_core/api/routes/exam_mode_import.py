"""Exam file import routes: post a file's text, read its preview by ticket, confirm the kept questions.

The text goes to the analysis lane (kind `import`) and nowhere else; the worker turns it into a preview
held in the RAM `PreviewStore`. Nothing touches a table before the confirm route. No text is logged or returned
except inside the owner's own preview. Paths sit under the `/exam-mode` prefix of the exam_mode router.
"""

from __future__ import annotations

import threading
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from kata_core.api.deps import Conn
from kata_core.api.routes.exam_mode import Caller, Cfg, Lane, next_ticket, request_time
from kata_core.config import Config
from kata_core.exam_mode.errors import SessionOpenError
from kata_core.exam_mode.file_import import (
    PREVIEW_EXPIRED,
    PREVIEW_PENDING,
    PREVIEW_READY,
    STATUS_PENDING,
    PreviewStore,
    confirm_preview,
    store_from_config,
)
from kata_core.exam_mode.lane import KIND_IMPORT, LaneItem

router = APIRouter(prefix="/exam-mode")

_STORE: PreviewStore | None = None
_STORE_LOCK = threading.Lock()
# One process lock for every confirm: a repeat confirm waits for the first, then reads its session id.
_CONFIRM_LOCK = threading.Lock()


def get_preview_store(cfg: Cfg) -> PreviewStore:
    """The one process preview store, built on first use from [exam_mode]. A dependency, so tests override it."""
    global _STORE
    with _STORE_LOCK:
        if _STORE is None:
            _STORE = store_from_config(cfg)
        return _STORE


Store = Annotated[PreviewStore, Depends(get_preview_store)]


class ConfirmIn(BaseModel):
    positions: list[int]


class ImportPendingOut(BaseModel):
    ticket: int
    status: str


class ImportReadyOut(BaseModel):
    ticket: int
    status: str
    # The parsed exam file: `title` and `questions`, each question with its matched concept ids.
    preview: dict[str, Any]


class ImportConfirmedOut(BaseModel):
    session_id: int


def _check_positions(cfg: Config, positions: list[int], count: int) -> None:
    """422 unless the kept positions are non-empty, unique, inside the preview and within the question cap."""
    limit = int(cfg.get("exam_mode", "max_import_questions"))
    if not positions or len(positions) > limit:
        raise HTTPException(status_code=422, detail=f"keep between 1 and {limit} questions")
    if len(set(positions)) != len(positions) or any(p < 0 or p >= count for p in positions):
        raise HTTPException(
            status_code=422, detail="positions must be unique and inside the preview"
        )


@router.post(
    "/import",
    status_code=202,
    responses={
        202: {"model": ImportPendingOut},
        413: {"description": "file over max_import_chars bytes, by Content-Length or as streamed"},
        422: {"description": "body is not UTF-8 text"},
        503: {"description": "preview store or analysis lane full"},
    },
)
async def post_import(
    request: Request, ctx: Caller, cfg: Cfg, lane: Lane, store: Store
) -> JSONResponse:
    """Queue an exam file's text for the model parse. 202 with the ticket.

    413 when the body is over `max_import_chars` bytes, by Content-Length or as streamed. 422 when the body
    is not UTF-8. 503 when the store or the lane is full. Nothing is written to a table.
    """
    max_bytes = int(cfg.get("exam_mode", "max_import_chars"))
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > max_bytes:
        raise HTTPException(status_code=413, detail=f"file over {max_bytes} bytes")
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(status_code=413, detail=f"file over {max_bytes} bytes")
        chunks.append(chunk)
    try:
        text = b"".join(chunks).decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=422, detail="file is not UTF-8 text") from exc

    now = request_time()
    ticket = next_ticket()
    if not store.put_pending(ticket, ctx.user_id, now.timestamp()):
        return JSONResponse(status_code=503, content={"detail": "preview store full"})
    item = LaneItem(
        ticket=ticket,
        user_id=ctx.user_id,
        session_id=0,
        position=0,
        text=text,
        choices=(),
        kind=KIND_IMPORT,
    )
    if not lane.put(item, now.timestamp()):
        store.discard(ticket)
        return JSONResponse(status_code=503, content={"detail": "analysis lane full"})
    return JSONResponse(status_code=202, content={"ticket": ticket, "status": STATUS_PENDING})


@router.get(
    "/import/{ticket}",
    status_code=200,
    responses={
        200: {"model": ImportReadyOut},
        202: {"model": ImportPendingOut},
        404: {"description": "another user's ticket, or an unknown one"},
        410: {"description": "preview past preview_ttl_seconds"},
    },
)
def get_import(ticket: int, ctx: Caller, store: Store) -> JSONResponse:
    """The preview for `ticket`: 202 while pending, 200 when ready, 410 after its TTL, 404 for another user."""
    entry = store.get(ticket, ctx.user_id, request_time().timestamp())
    if entry is None:
        raise HTTPException(status_code=404, detail="import not found")
    if entry.state == PREVIEW_PENDING:
        return JSONResponse(status_code=202, content={"ticket": ticket, "status": STATUS_PENDING})
    if entry.state == PREVIEW_EXPIRED:
        return JSONResponse(status_code=410, content={"detail": "preview expired"})
    if entry.state != PREVIEW_READY or entry.preview is None:
        raise HTTPException(status_code=500, detail="preview state unknown")
    return JSONResponse(
        status_code=200,
        content={"ticket": ticket, "status": PREVIEW_READY, "preview": entry.preview},
    )


@router.post(
    "/import/{ticket}/confirm",
    responses={
        200: {"model": ImportConfirmedOut},
        404: {"description": "another user's ticket, or an unknown one"},
        409: {"description": "preview pending, or an exam session is open"},
        410: {"description": "preview expired"},
        422: {"description": "kept positions empty, repeated or outside the preview"},
    },
)
def confirm_import(
    ticket: int, body: ConfirmIn, ctx: Caller, conn: Conn, cfg: Cfg, store: Store
) -> JSONResponse:
    """Save the kept questions as a finished session. 200 with `session_id`; a repeat confirm returns the same id.

    404 for another user's ticket, 410 after the TTL, 409 while pending or when an exam session is open.
    422 when the kept positions are not unique or not inside the preview.
    """
    # Held across the session_id check, the write and the mark, so a concurrent repeat confirm sees the id.
    with _CONFIRM_LOCK:
        entry = store.get(ticket, ctx.user_id, request_time().timestamp())
        if entry is None:
            raise HTTPException(status_code=404, detail="import not found")
        if entry.state == PREVIEW_EXPIRED:
            return JSONResponse(status_code=410, content={"detail": "preview expired"})
        if entry.state == PREVIEW_PENDING or entry.preview is None:
            return JSONResponse(status_code=409, content={"detail": "preview not ready"})
        if entry.session_id is not None:
            return JSONResponse(status_code=200, content={"session_id": entry.session_id})
        _check_positions(cfg, body.positions, len(entry.preview["questions"]))
        try:
            session_id = confirm_preview(
                conn, ctx.user_id, entry.preview, body.positions, request_time()
            )
        except SessionOpenError:
            return JSONResponse(status_code=409, content={"detail": "an exam session is open"})
        # Committed here, before the mark: get_conn commits only after the handler returns, so a failed
        # commit there would leave the store pointing at a session that does not exist.
        conn.commit()
        store.mark_confirmed(entry, session_id)
        return JSONResponse(status_code=200, content={"session_id": session_id})
