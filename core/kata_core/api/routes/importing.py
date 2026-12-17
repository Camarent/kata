"""Import routes: upload a skill list as text; the caller's marks are set for every listed topic."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel

from kata_core.api.deps import Conn, current_user, get_cfg, read_capped
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.importer.skill_list import ParseError, import_list

router = APIRouter(prefix="/import")


class ImportResponse(BaseModel):
    created_topics: int
    marked: int


@router.post(
    "",
    response_model=ImportResponse,
    responses={
        413: {"description": "body over [importing] max_bytes"},
        422: {"description": "bad line or body not UTF-8; nothing changes"},
    },
)
async def import_skill_list(
    request: Request,
    ctx: Annotated[UserContext, Depends(current_user)],
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
) -> ImportResponse:
    """Body: UTF-8 text, one 'Category / Topic [= Alias]' per line. A bad line or non-UTF-8 body is 422 and changes nothing.
    413 when the body passes `[importing] max_bytes`."""
    cap = int(cfg.get("importing", "max_bytes"))
    raw = await read_capped(request, cap, "body exceeds the import size cap")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=422, detail="body is not valid UTF-8") from exc
    try:
        # The DB work is sync: run it in the threadpool so it does not block the event loop.
        result = await run_in_threadpool(import_list, conn, ctx.user_id, text)
    except ParseError as exc:
        raise HTTPException(
            status_code=422,
            detail={"line": exc.line, "error": str(exc)},
        ) from exc
    return ImportResponse(created_topics=result.created_topics, marked=result.marked)
