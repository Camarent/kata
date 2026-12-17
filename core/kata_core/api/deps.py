"""FastAPI dependencies: config, per-request DB connection, and the authenticated user.

The app keeps its Config in `app.state.cfg` (set by create_app). Tests override `get_conn`
to point at the test database.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterator
from typing import Annotated, Any

import psycopg
from fastapi import Depends, Header, HTTPException, Request

from kata_core.auth.oidc import Claims, OidcValidator
from kata_core.auth.service import AuthContext, UserContext
from kata_core.config import Config
from kata_core.jobs.runner import Registry, load_registry
from kata_core.storage.provision import connect
from kata_core.storage.users import get_or_create_by_sub

BEARER_PREFIX = "Bearer "
# Attribute names that a guard sets on its dependency callable; openapi_meta reads them from the
# dependant tree of each route. They are schema facts only: no request path reads them.
AUTH_MARKER = "kata_auth"
FEATURE_MARKER = "kata_feature"
# Guards the lazy `app.state` builds below (and in routes): sync routes run in a threadpool.
APP_STATE_LOCK = threading.Lock()


def get_cfg(request: Request) -> Config:
    cfg: Config = request.app.state.cfg
    return cfg


def get_conn(cfg: Annotated[Config, Depends(get_cfg)]) -> Iterator[psycopg.Connection[Any]]:
    """One connection per request to the configured database; committed on success."""
    with connect(cfg) as conn:
        yield conn


Conn = Annotated[psycopg.Connection[Any], Depends(get_conn, scope="function")]


async def read_capped(request: Request, cap: int, detail: str) -> bytes:
    """Read the request body; 413 `detail` when it passes `cap` bytes, by Content-Length or as streamed."""
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > cap:
        raise HTTPException(status_code=413, detail=detail)
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > cap:
            raise HTTPException(status_code=413, detail=detail)
        chunks.append(chunk)
    return b"".join(chunks)


def get_registry(request: Request) -> Registry:
    """The app's one job Registry, loaded on first use and cached on `app.state`."""
    with APP_STATE_LOCK:
        registry: Registry | None = getattr(request.app.state, "registry", None)
        if registry is None:
            registry = load_registry()
            request.app.state.registry = registry
        return registry


def mark_guard(dependency: Callable[..., Any], marker: str, value: str) -> None:
    """Record a guard fact (`marker` = `value`) on the dependency callable for the OpenAPI walk."""
    setattr(dependency, marker, value)


def require_feature(name: str) -> Callable[[Config], None]:
    """Dependency: 404 `feature disabled: <name>` when `[<name>] enabled` is off in the config."""

    def _check(cfg: Annotated[Config, Depends(get_cfg)]) -> None:
        if not cfg.get(name, "enabled"):
            raise HTTPException(status_code=404, detail=f"feature disabled: {name}")

    mark_guard(_check, FEATURE_MARKER, name)
    return _check


def get_validator(request: Request) -> OidcValidator:
    """The app's one OIDC validator (it caches the JWKS), built on first use and kept on `app.state`."""
    with APP_STATE_LOCK:
        validator: OidcValidator | None = getattr(request.app.state, "oidc", None)
        if validator is None:
            validator = OidcValidator(request.app.state.cfg)
            request.app.state.oidc = validator
        return validator


def _bearer_claims(authorization: str | None, validator: OidcValidator) -> Claims:
    """The validated claims of `Authorization: Bearer <token>`; 401 when missing or invalid."""
    if authorization is None or not authorization.startswith(BEARER_PREFIX):
        raise HTTPException(status_code=401, detail="missing bearer token")
    claims = validator.validate(authorization[len(BEARER_PREFIX) :])
    if claims is None or not claims.subject:
        raise HTTPException(status_code=401, detail="invalid or revoked token")
    return claims


def _claim_text(claims: Claims, claim_name: str) -> str | None:
    value = claims.claims.get(claim_name)
    return value if isinstance(value, str) and value else None


def _caller(conn: psycopg.Connection[Any], cfg: Config, claims: Claims) -> AuthContext:
    """The caller behind validated `claims`. A machine subject never creates a user."""
    client_id = _claim_text(claims, "client_id")
    prefix = str(cfg.get("oidc", "machine_sub_prefix"))
    if not prefix:
        # Without a prefix a client-credentials subject is indistinguishable from a user: refuse all bearers.
        raise HTTPException(status_code=503, detail="oidc.machine_sub_prefix is not set")
    if claims.subject.startswith(prefix):
        return AuthContext(user_id=None, client_id=claims.subject, machine=True)
    display = _claim_text(claims, str(cfg.get("oidc", "name_claim"))) or _claim_text(
        claims, str(cfg.get("oidc", "username_claim"))
    )
    user_id = get_or_create_by_sub(conn, claims.subject, display)
    return AuthContext(user_id=user_id, client_id=client_id, machine=False)


def current_user(
    conn: Conn,
    cfg: Annotated[Config, Depends(get_cfg)],
    validator: Annotated[OidcValidator, Depends(get_validator)],
    authorization: Annotated[str | None, Header()] = None,
) -> UserContext:
    """The user behind a validated interactive OIDC bearer token.

    401 when the token is missing or invalid; 403 for a machine token (never a user).
    """
    ctx = _caller(conn, cfg, _bearer_claims(authorization, validator))
    if ctx.user_id is None:
        raise HTTPException(status_code=403, detail="machine token not allowed here")
    return UserContext(user_id=ctx.user_id, client_id=ctx.client_id)


mark_guard(current_user, AUTH_MARKER, "user")


def machine_or_user(route_name: str) -> Callable[..., AuthContext]:
    """Dependency factory: a machine token passes only on a route in `oidc.machine_routes`.

    Interactive tokens pass everywhere. Any other machine token gets 403.
    """

    def _dependency(
        conn: Conn,
        cfg: Annotated[Config, Depends(get_cfg)],
        validator: Annotated[OidcValidator, Depends(get_validator)],
        authorization: Annotated[str | None, Header()] = None,
    ) -> AuthContext:
        ctx = _caller(conn, cfg, _bearer_claims(authorization, validator))
        if ctx.machine and route_name not in list(cfg.get("oidc", "machine_routes")):
            raise HTTPException(status_code=403, detail="machine token not allowed here")
        return ctx

    mark_guard(_dependency, AUTH_MARKER, f"user-or-machine:{route_name}")
    return _dependency


def machine_only() -> Callable[..., AuthContext]:
    """Dependency: only a machine token passes. An interactive user token gets 403."""

    def _dependency(
        conn: Conn,
        cfg: Annotated[Config, Depends(get_cfg)],
        validator: Annotated[OidcValidator, Depends(get_validator)],
        authorization: Annotated[str | None, Header()] = None,
    ) -> AuthContext:
        ctx = _caller(conn, cfg, _bearer_claims(authorization, validator))
        if not ctx.machine:
            raise HTTPException(status_code=403, detail="interactive token not allowed here")
        return ctx

    mark_guard(_dependency, AUTH_MARKER, "machine")
    return _dependency
