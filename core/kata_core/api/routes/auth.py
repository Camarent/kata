"""Auth routes: who am I. Sign-in itself is OIDC; the core checks the bearer token on each request."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.storage.users import get_user

router = APIRouter(prefix="/auth")


class MeResponse(BaseModel):
    user_id: int
    name: str


@router.get(
    "/me", response_model=MeResponse, responses={401: {"description": "user no longer exists"}}
)
def me(ctx: Annotated[UserContext, Depends(current_user)], conn: Conn) -> MeResponse:
    user = get_user(conn, ctx.user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="user no longer exists")
    return MeResponse(user_id=user[0], name=user[1])
