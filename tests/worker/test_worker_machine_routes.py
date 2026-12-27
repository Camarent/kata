"""Every core route the worker calls is a `machine_or_user` route listed in `oidc.machine_routes`."""

from __future__ import annotations

import contextlib
import importlib
import inspect
import pkgutil
from pathlib import Path
from typing import Any

import pytest
from fastapi import APIRouter
from fastapi.routing import APIRoute
from kata_core.api import routes as routes_pkg
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.core_client import CoreClient

HOST_PATH = Path(__file__).resolve().parents[2] / "deploy" / "kata.host.toml"

# Worker routes that need a user id. A machine token has no user id there, so these stay
# `current_user` routes (owner decision pending, see .notes/later.md).
USER_ONLY_WORKER_ROUTES: frozenset[tuple[str, str]] = frozenset()

# Worker add-on usage routes (`/usage/addon`): the core route is owned by task-5, so it is absent
# from this branch; every other worker-called path must resolve to a core route.
ADDON_USAGE_PATH_SUFFIX = "/usage/addon"

# Worker relay routes: `machine_only`, so they take a machine token on every route and need no
# `oidc.machine_routes` entry.
MACHINE_ONLY_WORKER_ROUTES = frozenset(
    {
        ("POST", "/relay/calls"),
        ("GET", "/relay/calls/{job_id}"),
        ("GET", "/relay/presence"),
    }
)

# One call per public CoreClient method, with sample arguments.
CALLS: dict[str, tuple[Any, ...]] = {
    "next_job": (),
    "report": (1, "c", "t"),
    "output": (1, {}),
    "fail": (1,),
    "renew_job_lease": (1,),
    "renew_exam_item": (1,),
    "next_exam_analysis": (),
    "next_exam_import": (),
    "report_exam_analysis": (1, None, [], "unknown"),
    "report_exam_page": (1, []),
    "report_exam_import": (1, {}),
    "fail_exam_analysis": (1,),
    "serving": (1, None),
    "serving_exam": (),
    "document_file": (),
    "enqueue_relay_call": (1, "r"),
    "poll_relay_call": (1, 1),
    "relay_presence": (1,),
    "relay_presence_checked": (1,),
}


class _Tokens:
    def get(self) -> str:
        return "t"

    def forget(self) -> None:
        return None


def _worker_calls(cfg: Config) -> set[tuple[str, str]]:
    seen: set[tuple[str, str]] = set()
    client = CoreClient(cfg, token_source=_Tokens())  # type: ignore[arg-type]  # reason: stub token source

    def record(
        method: str, path: str, body: Any = None, read_limit: Any = None
    ) -> tuple[int, str, bytes]:
        seen.add((method, path.split("?", 1)[0]))
        return 204, "", b""

    client._exchange = record  # type: ignore[method-assign]  # reason: record calls, no network
    # The ledger calls need a bound job or exam question, as the loop binds one around every handler.
    for binding in (client.serving(1, "lease-a"), client.serving_exam()):
        with binding:
            for name, args in CALLS.items():
                # The stub answer may be an error; only the recorded call matters.
                with contextlib.suppress(Exception):
                    getattr(client, name)(*args)
    return seen


def _route_name(route: APIRoute) -> str | None:
    stack = list(route.dependant.dependencies)
    while stack:
        dep = stack.pop()
        call = dep.call
        if call is not None and call.__qualname__.startswith("machine_or_user."):
            return str(inspect.getclosurevars(call).nonlocals["route_name"])
        stack.extend(dep.dependencies)
    return None


def _is_machine_only(route: APIRoute) -> bool:
    stack = list(route.dependant.dependencies)
    while stack:
        dep = stack.pop()
        call = dep.call
        if call is not None and call.__qualname__.startswith("machine_only."):
            return True
        stack.extend(dep.dependencies)
    return False


def _all_routes() -> list[APIRoute]:
    """Every API route of the routes package (the app keeps included routers lazy)."""
    found: list[APIRoute] = []
    for info in pkgutil.iter_modules(routes_pkg.__path__):
        module = importlib.import_module(f"{routes_pkg.__name__}.{info.name}")
        router = getattr(module, "router", None)
        if isinstance(router, APIRouter):
            found.extend(r for r in router.routes if isinstance(r, APIRoute))
    return found


def _resolve(method: str, path: str) -> APIRoute:
    for route in _all_routes():
        if method in route.methods and route.path_regex.match(path):
            return route
    raise AssertionError(f"no route for {method} {path}")


def test_client_methods_all_covered() -> None:
    public = {
        n for n, _ in inspect.getmembers(CoreClient, inspect.isfunction) if not n.startswith("_")
    }
    assert public == set(CALLS)


@pytest.mark.parametrize("toml_path", [EXAMPLE_PATH, HOST_PATH], ids=["example", "host"])
def test_worker_routes_are_machine_routes(toml_path: Path) -> None:
    cfg = load_config(toml_path, env={})
    machine_routes = set(cfg.get("oidc", "machine_routes"))
    calls = _worker_calls(cfg)
    assert calls
    user_only: set[tuple[str, str]] = set()
    for method, path in sorted(calls):
        try:
            route = _resolve(method, path)
        except AssertionError:
            assert path.endswith(ADDON_USAGE_PATH_SUFFIX), f"no route for {method} {path}"
            continue
        if (method, route.path) in MACHINE_ONLY_WORKER_ROUTES:
            assert _is_machine_only(route), f"{method} {route.path} must take machine_only()"
            assert _route_name(route) is None, f"{method} {route.path} must not take a route name"
            continue
        name = _route_name(route)
        if name is None:
            user_only.add((method, route.path))
            continue
        assert name in machine_routes, f"{method} {path} ({name}) missing from oidc.machine_routes"
    assert user_only == set(USER_ONLY_WORKER_ROUTES)
