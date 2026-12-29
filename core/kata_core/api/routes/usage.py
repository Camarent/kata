"""Usage routes: record the caller's spend for today and read today's totals.

The user id always comes from `current_user`, never from the body or the path.
"""

from __future__ import annotations

from calendar import monthrange
from datetime import UTC, date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.storage.usage import add_usage, get_addon_usage, get_addon_usage_between, get_usage

router = APIRouter(prefix="/usage")

Caller = Annotated[UserContext, Depends(current_user)]


class UsageIn(BaseModel):
    micro_usd: int = Field(ge=0)


class AddonUsageIn(BaseModel):
    model: str = Field(min_length=1, max_length=100)
    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)
    cache_creation_input_tokens: int = Field(default=0, ge=0)
    cache_read_input_tokens: int = Field(default=0, ge=0)


class AddonModelUsageOut(BaseModel):
    model: str
    input_tokens: int
    output_tokens: int
    cache_creation_input_tokens: int
    cache_read_input_tokens: int
    calls: int


class UsageOut(BaseModel):
    day: str
    micro_usd: int
    calls: int


class UsageReadOut(UsageOut):
    """GET /usage: server-key totals plus advisory add-on tokens by model. Other usage routes keep UsageOut."""

    addon: list[AddonModelUsageOut] = Field(default_factory=list)


@router.post(
    "",
    status_code=204,
    responses={422: {"description": "negative or non-integer `micro_usd`"}},
)
def record_usage(body: UsageIn, ctx: Caller, conn: Conn) -> Response:
    """Add spend to the caller's row for today (UTC) and count one call."""
    add_usage(conn, ctx.user_id, datetime.now(UTC).date(), body.micro_usd)
    return Response(status_code=204)


@router.get("", response_model=UsageReadOut)
def read_usage(ctx: Caller, conn: Conn) -> UsageReadOut:
    """The caller's server-key spend and call count, plus add-on tokens by model, for today (UTC).

    micro_usd and calls count server-key spend only. Zeros and an empty addon list when nothing is recorded.
    """
    today = datetime.now(UTC).date()
    micro_usd, calls = get_usage(conn, ctx.user_id, today)
    addon = [
        AddonModelUsageOut(
            model=model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            cache_creation_input_tokens=cache_creation,
            cache_read_input_tokens=cache_read,
            calls=addon_calls,
        )
        for model, input_tokens, output_tokens, cache_creation, cache_read, addon_calls in (
            get_addon_usage(conn, ctx.user_id, today)
        )
    ]
    return UsageReadOut(day=today.isoformat(), micro_usd=micro_usd, calls=calls, addon=addon)


class UsageMonthOut(BaseModel):
    """GET /usage/month: the caller's add-on tokens by model over the current month (UTC)."""

    month: str
    addon: list[AddonModelUsageOut] = Field(default_factory=list)


@router.get("/month", response_model=UsageMonthOut)
def read_usage_month(ctx: Caller, conn: Conn) -> UsageMonthOut:
    """The caller's add-on tokens by model for the current month (UTC), summed over its days.

    Empty addon list when nothing is recorded this month.
    """
    today = datetime.now(UTC).date()
    last_day = date(today.year, today.month, monthrange(today.year, today.month)[1])
    addon = [
        AddonModelUsageOut(
            model=model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            cache_creation_input_tokens=cache_creation,
            cache_read_input_tokens=cache_read,
            calls=addon_calls,
        )
        for model, input_tokens, output_tokens, cache_creation, cache_read, addon_calls in (
            get_addon_usage_between(conn, ctx.user_id, today.replace(day=1), last_day)
        )
    ]
    return UsageMonthOut(month=today.strftime("%Y-%m"), addon=addon)
