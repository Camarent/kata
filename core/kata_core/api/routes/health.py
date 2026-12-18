"""Deep health: GET /v1/health/deep checks the database and that every migration file is applied.

Unauthenticated, so the answer carries only check names, booleans and cloud usage counts: never row
content, user or model ids, config values or driver error text. 200 when every check passes, 503 with
the failed check names otherwise. Only the checks decide the status code; cloud usage is informative.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from kata_core.api.deps import get_cfg
from kata_core.config import Config, ConfigError
from kata_core.model_routing import load_routing
from kata_core.relay.cost_guard import cloud_tiers, over_soft_limit, sum_by_tier
from kata_core.storage.provision import connect, ping, pending_migrations
from kata_core.storage.usage import sum_addon_usage_by_model

router = APIRouter(prefix="/v1/health")

Cfg = Annotated[Config, Depends(get_cfg)]


class HealthChecksOut(BaseModel):
    """Each check by name: true when it passes."""

    db: bool
    migrations: bool


class CloudTierUsageOut(BaseModel):
    """One cloud tier today (UTC), summed over all users: call and token counts, and whether a soft limit is reached."""

    calls: int
    input_tokens: int
    output_tokens: int
    over_soft_limit: bool


class DeepHealthOkOut(BaseModel):
    """200: every check passes. `cloud_usage` is keyed by tier name; empty when the usage cannot be read."""

    status: Literal["ok"]
    checks: HealthChecksOut
    cloud_usage: dict[str, CloudTierUsageOut]


class DeepHealthFailOut(BaseModel):
    """503: `failed` names the checks that did not pass."""

    status: Literal["fail"]
    failed: list[str]
    checks: HealthChecksOut
    cloud_usage: dict[str, CloudTierUsageOut]


def _migrations_current(conn: psycopg.Connection[Any]) -> bool:
    """True when every migration file on disk is recorded as applied."""
    try:
        return not pending_migrations(conn)
    except FileNotFoundError:
        return False


def _cloud_usage_today(conn: psycopg.Connection[Any], cfg: Config) -> dict[str, dict[str, Any]]:
    """Cloud usage of today (UTC) per cloud tier. Empty when the routing or the usage cannot be read.

    A failed read rolls back its savepoint only, so the checks already run keep their result.
    """
    try:
        tiers = cloud_tiers(load_routing(cfg))
        with conn.transaction():
            rows = sum_addon_usage_by_model(conn, datetime.now(UTC).date())
    except (ConfigError, psycopg.Error):
        return {}
    totals = sum_by_tier(tiers, rows)
    return {
        tier.name: {
            "calls": totals[tier.name].calls,
            "input_tokens": totals[tier.name].input_tokens,
            "output_tokens": totals[tier.name].output_tokens,
            "over_soft_limit": over_soft_limit(tier, totals[tier.name]),
        }
        for tier in tiers
    }


def _run_checks(cfg: Config) -> tuple[dict[str, bool], dict[str, dict[str, Any]]]:
    """Each check result, and the cloud usage of today. A database that cannot be reached fails both
    checks and reports no usage."""
    try:
        with connect(cfg) as conn:
            ping(conn)
            checks = {"db": True, "migrations": _migrations_current(conn)}
            return checks, _cloud_usage_today(conn, cfg)
    except (psycopg.Error, OSError):
        return {"db": False, "migrations": False}, {}


@router.get(
    "/deep",
    responses={
        200: {"model": DeepHealthOkOut, "description": "every check passes"},
        503: {
            "model": DeepHealthFailOut,
            "description": "the database is unreachable or migrations are pending",
        },
    },
)
def deep_health(cfg: Cfg) -> JSONResponse:
    checks, cloud_usage = _run_checks(cfg)
    failed = sorted(name for name, passed in checks.items() if not passed)
    if failed:
        return JSONResponse(
            status_code=503,
            content={
                "status": "fail",
                "failed": failed,
                "checks": checks,
                "cloud_usage": cloud_usage,
            },
        )
    return JSONResponse(
        status_code=200,
        content={"status": "ok", "checks": checks, "cloud_usage": cloud_usage},
    )
