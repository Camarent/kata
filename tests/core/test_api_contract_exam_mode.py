"""Characterization of the exam-mode replies that the schema types: rules, signals and pages.

Each assertion pins the full JSON body and the status. The rules expectation is read from the shipped
rules file directly, not from the route, so a change in the route shows up here.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from pydantic import ConfigDict
from kata_core.api.deps import get_conn, get_validator
from kata_core.api.routes import exam_mode as exam_routes
from kata_core.config import Config
from kata_core.exam_mode.lane import AnalysisLane
from kata_core.exam_mode.rules import SHIPPED_RULES_PATH
from support.oidc import FakeOidcValidator, bearer_for
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)
QUESTION = "What does the decorator return when it wraps a generator?"
CLOCK: dict[str, datetime] = {"now": T0}
RULE_FIELDS = ("id", "container", "option", "question", "picked", "groupBy")


def _config(cfg: Config, exam_analyse: str) -> Config:
    """A copy of `cfg` whose `exam_analyse` chain starts at a cloud tier ("cloud") or a local tier."""
    sections = {section: dict(values) for section, values in cfg.sections.items()}
    sections["model_chains"]["exam_analyse"] = (
        ["low"] if exam_analyse == "cloud" else ["kata-l", "low"]
    )
    sections["models"]["local_enabled"] = True  # the example sets false, which drops local tiers
    return Config(sections=sections)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> dict[str, datetime]:
    monkeypatch.setattr(exam_routes, "request_time", lambda: CLOCK["now"])
    CLOCK["now"] = T0
    return CLOCK


@pytest.fixture
def lane(cfg: Config) -> AnalysisLane:
    return AnalysisLane(max_items=int(cfg.get("exam_mode", "lane_max_items")), lease_seconds=120)


def _client(db: ScratchDatabase, cfg: Config, lane: AnalysisLane) -> Iterator[TestClient]:
    app = create_app(cfg)

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    app.dependency_overrides[exam_routes.get_exam_lane] = lambda: lane
    with TestClient(app) as http:
        yield http


@pytest.fixture
def local_client(db: ScratchDatabase, cfg: Config, lane: AnalysisLane) -> Iterator[TestClient]:
    yield from _client(db, _config(cfg, "local"), lane)


@pytest.fixture
def cloud_client(db: ScratchDatabase, cfg: Config, lane: AnalysisLane) -> Iterator[TestClient]:
    yield from _client(db, _config(cfg, "cloud"), lane)


def _start_session(client: TestClient, headers: dict[str, str]) -> int:
    resp = client.post("/exam-mode/sessions", json={"site_host": "exam.example"}, headers=headers)
    assert resp.status_code == 200
    session_id: int = resp.json()["id"]
    return session_id


def _signal(client: TestClient, headers: dict[str, str], session_id: int, position: int) -> Any:
    return client.post(
        f"/exam-mode/sessions/{session_id}/signals",
        json={"position": position, "question": QUESTION, "choices": ["a", "b"], "picked": 1},
        headers=headers,
    )


def _page(client: TestClient, headers: dict[str, str], session_id: int) -> Any:
    return client.post(
        f"/exam-mode/sessions/{session_id}/pages", json={"text": QUESTION}, headers=headers
    )


def test_rules_200_matches_the_shipped_file_field_for_field(
    local_client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = bearer_for(db, "ana")
    resp = local_client.get("/exam-mode/rules", headers=headers)
    assert resp.status_code == 200
    shipped = json.loads(Path(SHIPPED_RULES_PATH).read_text(encoding="utf-8"))
    expected_rules = [
        {field: rule.get(field) for field in RULE_FIELDS} for rule in shipped["rules"]
    ]
    assert resp.json() == {"version": shipped["version"], "rules": expected_rules}


def test_signal_first_post_is_202_with_position_and_status(
    local_client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = bearer_for(db, "ana")
    sid = _start_session(local_client, headers)
    resp = _signal(local_client, headers, sid, 1)
    assert resp.status_code == 202
    assert resp.json() == {"position": 1, "status": "pending"}


def test_signal_repeat_position_is_200_with_recorded_false(
    local_client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = bearer_for(db, "ana")
    sid = _start_session(local_client, headers)
    assert _signal(local_client, headers, sid, 1).status_code == 202
    resp = _signal(local_client, headers, sid, 1)
    assert resp.status_code == 200
    assert resp.json() == {"position": 1, "recorded": False}


def test_page_with_local_target_is_202_queued_true(
    local_client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = bearer_for(db, "ana")
    sid = _start_session(local_client, headers)
    resp = _page(local_client, headers, sid)
    assert resp.status_code == 202
    assert resp.json() == {"status": "pending", "queued": True}


def test_page_with_cloud_target_is_202_queued_false(
    cloud_client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = bearer_for(db, "ana")
    sid = _start_session(cloud_client, headers)
    resp = _page(cloud_client, headers, sid)
    assert resp.status_code == 202
    assert resp.json() == {"status": "pending", "queued": False}


class _StrictRule(exam_routes.RuleOut):
    model_config = ConfigDict(extra="forbid")


class _StrictRules(exam_routes.RulesOut):
    model_config = ConfigDict(extra="forbid")
    rules: list[_StrictRule]


class _StrictSignalRepeat(exam_routes.SignalRepeatOut):
    model_config = ConfigDict(extra="forbid")


class _StrictSignalAccepted(exam_routes.SignalAcceptedOut):
    model_config = ConfigDict(extra="forbid")


class _StrictPageAccepted(exam_routes.PageAcceptedOut):
    model_config = ConfigDict(extra="forbid")


def test_rules_reply_validates_against_a_strict_copy(
    local_client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = bearer_for(db, "ana")
    resp = local_client.get("/exam-mode/rules", headers=headers)
    assert _StrictRules.model_validate(resp.json()).version == 1


def test_signal_replies_validate_against_strict_copies(
    local_client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = bearer_for(db, "ana")
    sid = _start_session(local_client, headers)
    accepted = _signal(local_client, headers, sid, 1)
    repeat = _signal(local_client, headers, sid, 1)
    assert _StrictSignalAccepted.model_validate(accepted.json()).position == 1
    assert _StrictSignalRepeat.model_validate(repeat.json()).recorded is False


def test_page_replies_validate_against_strict_copies(
    local_client: TestClient,
    cloud_client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    clock: dict[str, datetime],
) -> None:
    headers = bearer_for(db, "ana")
    local_sid = _start_session(local_client, headers)
    local_reply = _page(local_client, headers, local_sid)
    assert _StrictPageAccepted.model_validate(local_reply.json()).queued is True
    cloud_sid = _start_session(cloud_client, headers)
    cloud_reply = _page(cloud_client, headers, cloud_sid)
    assert _StrictPageAccepted.model_validate(cloud_reply.json()).queued is False


def test_the_three_operations_have_non_empty_2xx_schemas(cfg: Config) -> None:
    spec = create_app(cfg).openapi()
    expected = {
        ("/exam-mode/rules", "get", "200"): "RulesOut",
        ("/exam-mode/sessions/{session_id}/signals", "post", "200"): "SignalRepeatOut",
        ("/exam-mode/sessions/{session_id}/signals", "post", "202"): "SignalAcceptedOut",
        ("/exam-mode/sessions/{session_id}/pages", "post", "202"): "PageAcceptedOut",
    }
    for (path, method, status), model in expected.items():
        responses = spec["paths"][path][method]["responses"]
        schema = responses[status]["content"]["application/json"]["schema"]
        assert schema == {"$ref": f"#/components/schemas/{model}"}
    assert "200" not in spec["paths"]["/exam-mode/sessions/{session_id}/pages"]["post"]["responses"]
