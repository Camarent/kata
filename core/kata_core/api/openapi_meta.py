"""OpenAPI facts from the guards: security, `x-kata-auth` and `x-kata-feature` per operation.

`mount_openapi_meta` wraps `app.openapi`. Each guard marks its dependency callable (see
`mark_guard` in deps). The walk reads the marks from each effective route's dependant tree, which
FastAPI builds with the router-level and the route-level dependencies, so both count.
The schema changes only; no request reads it.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

from fastapi import FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts

from kata_core.api.deps import AUTH_MARKER, FEATURE_MARKER

BEARER_SCHEME = "bearer"
BEARER_SECURITY_SCHEMA = {"type": "http", "scheme": "bearer"}


def _guard_callables(dependant: Dependant) -> Iterator[Any]:
    """Every dependency callable under `dependant`, the dependant's own call first."""
    yield dependant.call
    for sub in dependant.dependencies:
        yield from _guard_callables(sub)


def _first_mark(dependant: Dependant, marker: str) -> str | None:
    """The value of the first guard under `dependant` that sets `marker`, or None."""
    for call in _guard_callables(dependant):
        value = getattr(call, marker, None)
        if value is not None:
            return str(value)
    return None


def _add_operation_facts(paths: dict[str, Any], route: Any) -> None:
    """Add the guard facts of one effective route to its operations in `paths`."""
    auth = _first_mark(route.dependant, AUTH_MARKER)
    feature = _first_mark(route.dependant, FEATURE_MARKER)
    if auth is None and feature is None:
        return
    for method in route.methods:
        operation = paths[route.path_format][method.lower()]
        if auth is not None:
            operation["security"] = [{BEARER_SCHEME: []}]
            operation["x-kata-auth"] = auth
        if feature is not None:
            operation["x-kata-feature"] = feature


def add_guard_facts(app: FastAPI, schema: dict[str, Any]) -> None:
    """Write the guard facts of every route of `app` into `schema`, in place."""
    components = schema.setdefault("components", {})
    components.setdefault("securitySchemes", {})[BEARER_SCHEME] = BEARER_SECURITY_SCHEMA
    paths = schema.get("paths", {})
    for route in iter_route_contexts(app.routes):
        if isinstance(route.original_route, APIRoute) and route.include_in_schema:
            _add_operation_facts(paths, route)


def mount_openapi_meta(app: FastAPI) -> None:
    """Make `app.openapi()` return the FastAPI schema plus the guard facts."""
    base_openapi = app.openapi

    def openapi() -> dict[str, Any]:
        schema = base_openapi()
        add_guard_facts(app, schema)
        return schema

    # FastAPI reads `self.openapi` at request time, so an instance attribute replaces the method.
    setattr(app, "openapi", openapi)
