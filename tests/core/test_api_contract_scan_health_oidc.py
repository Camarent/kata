"""Characterization of the scan overview, deep health and extension settings replies, before they get response models."""

from __future__ import annotations

from typing import Any

import json
from typing import Literal

import pytest
from fastapi.testclient import TestClient
from kata_core.api import openapi_export
from kata_core.api.app import create_app
from kata_core.api.routes import health
from kata_core.config import Config
from pydantic import BaseModel, ConfigDict
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

ISSUER = "https://id.example.test"
CLIENT_ID = "extension-client-test"


# Test-only copies of the health replies that refuse any key the route does not declare.
class _StrictChecks(BaseModel):
    model_config = ConfigDict(extra="forbid")

    db: bool
    migrations: bool


class _StrictCloudTier(BaseModel):
    model_config = ConfigDict(extra="forbid")

    calls: int
    input_tokens: int
    output_tokens: int
    over_soft_limit: bool


class _StrictHealthOk(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["ok"]
    checks: _StrictChecks
    cloud_usage: dict[str, _StrictCloudTier]


class _StrictHealthFail(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["fail"]
    failed: list[str]
    checks: _StrictChecks
    cloud_usage: dict[str, _StrictCloudTier]


# The 13 operations of the Untyped routes inventory (docs/research/api-contract-routes.md).
UNTYPED_OPERATIONS: list[tuple[str, str]] = [
    ("get", "/exam-mode/rules"),
    ("post", "/exam-mode/import"),
    ("get", "/exam-mode/import/{ticket}"),
    ("post", "/exam-mode/import/{ticket}/confirm"),
    ("post", "/exam-mode/sessions/{session_id}/signals"),
    ("post", "/exam-mode/sessions/{session_id}/pages"),
    ("post", "/summary"),
    ("get", "/jokes/next"),
    ("get", "/v1/courses/{course_id}/progress"),
    ("put", "/v1/courses/{course_id}/progress"),
    ("get", "/scan/overview"),
    ("get", "/v1/health/deep"),
    ("get", "/v1/oidc/extension-settings"),
]


def test_scan_overview_full_reply_uses_camel_case_keys(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    topic = client.post("/topics", json={"category": "lang", "label": "python"}, headers=headers)
    assert topic.status_code == 200
    topic_id: int = topic.json()["id"]
    concept = client.post(
        "/concepts", json={"topic_id": topic_id, "label": "closures"}, headers=headers
    )
    assert concept.status_code == 200
    concept_id: int = concept.json()["id"]

    resp = client.get("/scan/overview", params={"topic_id": topic_id}, headers=headers)

    assert resp.status_code == 200
    assert resp.json() == {
        "topicId": topic_id,
        "area": "lang",
        "topic": "python",
        "counts": {"new": 1, "learning": 0, "known": 0},
        "concepts": [{"conceptId": concept_id, "label": "closures", "state": "new"}],
    }


def test_deep_health_200_has_no_failed_key(
    client: TestClient, db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(health, "connect", lambda _cfg: db.connect())

    resp = client.get("/v1/health/deep")

    assert resp.status_code == 200
    body: dict[str, Any] = resp.json()
    assert set(body) == {"status", "checks", "cloud_usage"}
    assert body["status"] == "ok"
    assert body["checks"] == {"db": True, "migrations": True}


def test_deep_health_503_carries_failed_names(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _unreachable(_cfg: Any) -> Any:
        raise OSError("no route to host")

    monkeypatch.setattr(health, "connect", _unreachable)

    resp = client.get("/v1/health/deep")

    assert resp.status_code == 503
    assert resp.json() == {
        "status": "fail",
        "failed": ["db", "migrations"],
        "checks": {"db": False, "migrations": False},
        "cloud_usage": {},
    }


def test_extension_settings_200_with_configured_issuer_and_client_id(cfg: Config) -> None:
    sections = {key: dict(value) for key, value in cfg.sections.items()}
    sections["oidc"].update(issuer=ISSUER, extension_client_id=CLIENT_ID)
    with TestClient(create_app(Config(sections=sections))) as http:
        resp = http.get("/v1/oidc/extension-settings")

    assert resp.status_code == 200
    assert resp.json() == {"issuer": ISSUER, "client_id": CLIENT_ID}


def test_health_replies_validate_against_strict_copies(
    client: TestClient, db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(health, "connect", lambda _cfg: db.connect())
    ok = client.get("/v1/health/deep")
    assert ok.status_code == 200
    _StrictHealthOk.model_validate(ok.json())

    def _unreachable(_cfg: Any) -> Any:
        raise OSError("no route to host")

    monkeypatch.setattr(health, "connect", _unreachable)
    failed = client.get("/v1/health/deep")
    assert failed.status_code == 503
    _StrictHealthFail.model_validate(failed.json())


def _resolve(schema: dict[str, Any], components: dict[str, Any]) -> dict[str, Any]:
    if "$ref" in schema:
        resolved: dict[str, Any] = components[schema["$ref"].rsplit("/", 1)[1]]
        return resolved
    return schema


def _has_named_properties(schema: dict[str, Any], components: dict[str, Any]) -> bool:
    """True when the schema is an object with named properties, or an array of one."""
    resolved = _resolve(schema, components)
    if resolved.get("type") == "array":
        return _has_named_properties(resolved["items"], components)
    return bool(resolved.get("properties"))


@pytest.mark.parametrize(("method", "path"), UNTYPED_OPERATIONS)
def test_untyped_route_has_named_2xx_json_schema(method: str, path: str) -> None:
    schema: dict[str, Any] = json.loads(openapi_export.schema_text())
    components: dict[str, Any] = schema["components"]["schemas"]
    responses: dict[str, Any] = schema["paths"][path][method]["responses"]
    success = [code for code in responses if code.startswith("2")]
    assert success, f"{method.upper()} {path} documents no 2xx reply"
    for code in success:
        body_schema = responses[code].get("content", {}).get("application/json", {}).get("schema")
        assert body_schema, f"{method.upper()} {path} {code} has no JSON schema"
        assert _has_named_properties(body_schema, components), (
            f"{method.upper()} {path} {code} schema has no named properties"
        )
