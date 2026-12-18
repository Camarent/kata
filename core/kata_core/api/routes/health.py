"""Deep health: GET /v1/health/deep checks the database and that every migration file is applied.

Unauthenticated, so the answer carries only check names and booleans: never row content, config
values or driver error text. 200 when every check passes, 503 with the failed check names otherwise.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from kata_core.api.deps import get_cfg
from kata_core.config import Config
from kata_core.storage.provision import connect, ping, pending_migrations

router = APIRouter(prefix="/v1/health")

Cfg = Annotated[Config, Depends(get_cfg)]


class HealthChecksOut(BaseModel):
    """Each check by name: true when it passes."""

    db: bool
    migrations: bool


class DeepHealthOkOut(BaseModel):
    """200: every check passes."""

    status: Literal["ok"]
    checks: HealthChecksOut


class DeepHealthFailOut(BaseModel):
    """503: `failed` names the checks that did not pass."""

    status: Literal["fail"]
    failed: list[str]
    checks: HealthChecksOut


def _migrations_current(conn: psycopg.Connection[Any]) -> bool:
    """True when every migration file on disk is recorded as applied."""
    try:
        return not pending_migrations(conn)
    except FileNotFoundError:
        return False


def _run_checks(cfg: Config) -> dict[str, bool]:
    """Each check result; a database that cannot be reached fails both checks."""
    try:
        with connect(cfg) as conn:
            ping(conn)
            return {"db": True, "migrations": _migrations_current(conn)}
    except (psycopg.Error, OSError):
        return {"db": False, "migrations": False}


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
    checks = _run_checks(cfg)
    failed = sorted(name for name, passed in checks.items() if not passed)
    if failed:
        return JSONResponse(
            status_code=503,
            content={"status": "fail", "failed": failed, "checks": checks},
        )
    return JSONResponse(status_code=200, content={"status": "ok", "checks": checks})
