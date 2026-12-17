"""MCP route: POST /mcp answers one JSON-RPC message for the caller's OIDC bearer token.

The token is validated like every API route (`api.deps.current_user`): 401 when missing or
invalid, 403 for a machine token. Scope tokens are gone.
"""

from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response

from kata_core.api.deps import Conn, current_user, get_cfg
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.mcp.rpc import JSONRPC_VERSION, PARSE_ERROR, handle

router = APIRouter(prefix="/mcp")

Caller = Annotated[UserContext, Depends(current_user)]


@router.post(
    "",
    responses={
        401: {"description": "the bearer token is missing or invalid"},
        403: {"description": "a machine token is refused"},
    },
)
async def mcp_post(
    request: Request,
    ctx: Caller,
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
) -> Response:
    """Answer one JSON-RPC message. 204 when no reply is due (a notification)."""
    raw = await request.body()
    try:
        message: Any = json.loads(raw)
    except ValueError:  # bad JSON or bad UTF-8: JSON-RPC parse error, still HTTP 200
        return JSONResponse(
            {
                "jsonrpc": JSONRPC_VERSION,
                "id": None,
                "error": {"code": PARSE_ERROR, "message": "parse error"},
            }
        )
    # The RPC handler does sync DB and search work: run it in the threadpool, off the event loop.
    reply = await run_in_threadpool(handle, conn, cfg, ctx.user_id, message)
    if reply is None:
        return Response(status_code=204)
    return JSONResponse(reply)
