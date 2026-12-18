"""OpenAPI guard facts: security, x-kata-auth and x-kata-feature on the real app schema."""

from __future__ import annotations

from typing import Any

from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts

from kata_core.api.app import create_app
from kata_core.api.deps import current_user
from kata_core.config import Config


def _schema() -> dict[str, Any]:
    return create_app(Config(sections={})).openapi()


def _operation(schema: dict[str, Any], method: str, path: str) -> dict[str, Any]:
    return schema["paths"][path][method]


def _tree_has(dependant: Dependant, target: object) -> bool:
    if dependant.call is target:
        return True
    return any(_tree_has(sub, target) for sub in dependant.dependencies)


def test_user_route_carries_user_auth_and_bearer_security() -> None:
    operation = _operation(_schema(), "get", "/topics")

    assert operation["x-kata-auth"] == "user"
    assert operation["security"] == [{"bearer": []}]


def test_machine_route_carries_machine_auth() -> None:
    operation = _operation(_schema(), "get", "/relay/presence")

    assert operation["x-kata-auth"] == "machine"
    assert operation["security"] == [{"bearer": []}]


def test_user_or_machine_route_names_its_machine_route() -> None:
    operation = _operation(_schema(), "get", "/jobs/next")

    assert operation["x-kata-auth"] == "user-or-machine:jobs.pull"


def test_unguarded_routes_have_no_security() -> None:
    schema = _schema()

    assert "security" not in _operation(schema, "get", "/v1/health/deep")
    assert "security" not in _operation(schema, "get", "/v1/oidc/extension-settings")


def test_bearer_scheme_is_in_components() -> None:
    schema = _schema()

    assert schema["components"]["securitySchemes"]["bearer"] == {"type": "http", "scheme": "bearer"}


def test_feature_guard_is_router_level_for_plan_and_syllabi() -> None:
    schema = _schema()
    plan_ops = [
        op
        for path, ops in schema["paths"].items()
        if path.startswith("/v1/plan")
        for op in ops.values()
    ]
    syllabi_ops = [
        op
        for path, ops in schema["paths"].items()
        if path.startswith("/v1/syllabi")
        for op in ops.values()
    ]

    assert plan_ops and all(op["x-kata-feature"] == "planning" for op in plan_ops)
    assert syllabi_ops and all(op["x-kata-feature"] == "syllabus" for op in syllabi_ops)


def test_route_level_feature_guard_marks_only_its_operation() -> None:
    schema = _schema()
    course_from_list = [
        op
        for path, ops in schema["paths"].items()
        if path.endswith("/course")
        for method, op in ops.items()
        if method == "post" and "{list_id}" in path
    ]

    assert len(course_from_list) == 1
    assert course_from_list[0]["x-kata-feature"] == "trainer"


def test_route_without_feature_guard_has_no_feature_fact() -> None:
    assert "x-kata-feature" not in _operation(_schema(), "get", "/topics")


def test_every_operation_with_current_user_has_security() -> None:
    app = create_app(Config(sections={}))
    schema = app.openapi()
    checked = 0
    for route in iter_route_contexts(app.routes):
        if not isinstance(route.original_route, APIRoute) or not route.include_in_schema:
            continue
        if not _tree_has(route.dependant, current_user):
            continue
        for method in route.methods:
            checked += 1
            assert "security" in schema["paths"][route.path_format][method.lower()], (
                route.path_format
            )
    assert checked > 0
