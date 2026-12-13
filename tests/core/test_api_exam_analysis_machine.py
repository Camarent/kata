"""Exam analysis worker routes accept a machine token only where `oidc.machine_routes` lists the
route name. The worker leases and fails questions across users, so a listed machine token passes;
an unlisted one gets 403. Interactive tokens keep passing as before."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.api.routes import exam_mode as exam_routes
from kata_core.api.routes import exam_mode_analysis as analysis_routes
from kata_core.config import Config
from kata_core.exam_mode.lane import AnalysisLane
from kata_core.storage.usage import get_usage
from support.oidc import FAKE_PREFIX, FakeOidcValidator, bearer_and_user, bearer_for
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)
QUESTION = "What does the decorator return when it wraps a generator?"
CLOCK: dict[str, Any] = {"now": T0}


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    monkeypatch.setattr(exam_routes, "request_time", lambda: CLOCK["now"])
    monkeypatch.setattr(analysis_routes, "_now", lambda: CLOCK["now"])
    CLOCK["now"] = T0
    return CLOCK


def _build_client(db: ScratchDatabase, cfg: Config, lane: AnalysisLane) -> Iterator[TestClient]:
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
def lane() -> AnalysisLane:
    return AnalysisLane(max_items=10, lease_seconds=120)


@pytest.fixture
def client(db: ScratchDatabase, cfg: Config, lane: AnalysisLane) -> Iterator[TestClient]:
    yield from _build_client(db, cfg, lane)


def _machine(cfg: Config) -> dict[str, str]:
    prefix = cfg.get("oidc", "machine_sub_prefix")
    return {"Authorization": f"Bearer {FAKE_PREFIX}{prefix}worker"}


def _queue_question(client: TestClient, headers: dict[str, str]) -> None:
    """Ana's interactive token starts a session and records one question into the lane."""
    started = client.post(
        "/exam-mode/sessions", json={"site_host": "exam.example"}, headers=headers
    )
    assert started.status_code == 200
    session_id = started.json()["id"]
    resp = client.post(
        f"/exam-mode/sessions/{session_id}/signals",
        json={"position": 1, "question": QUESTION, "choices": ["a", "b"], "picked": 1},
        headers=headers,
    )
    assert resp.status_code == 202


def test_listed_machine_token_leases_and_fails_across_users(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, Any]
) -> None:
    ana = bearer_for(db, "ana")
    _queue_question(client, ana)
    machine = _machine(cfg)

    leased = client.get("/exam-mode/analysis/next", headers=machine)
    assert leased.status_code == 200
    ticket = leased.json()["ticket"]

    failed = client.post(f"/exam-mode/analysis/{ticket}/fail", headers=machine)
    assert failed.status_code == 204


def test_machine_token_refused_when_route_not_listed(
    db: ScratchDatabase, cfg: Config, lane: AnalysisLane, clock: dict[str, Any]
) -> None:
    narrowed = Config(
        sections={
            **cfg.sections,
            "oidc": {**cfg.sections["oidc"], "machine_routes": ["jobs.pull"]},
        }
    )
    for http in _build_client(db, narrowed, lane):
        resp = http.get("/exam-mode/analysis/next", headers=_machine(narrowed))
        assert resp.status_code == 403


def _usage_of(db: ScratchDatabase, user_id: int) -> tuple[int, int]:
    with db.connect() as conn:
        return get_usage(conn, user_id, T0.date())


def test_machine_usage_on_leased_question_lands_on_question_owner(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, Any]
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    bo_id, _ = bearer_and_user(db, "bo")
    _queue_question(client, ana)
    machine = _machine(cfg)
    ticket = client.get("/exam-mode/analysis/next", headers=machine).json()["ticket"]

    posted = client.post(
        f"/exam-mode/analysis/{ticket}/usage", json={"micro_usd": 700}, headers=machine
    )
    read = client.get(f"/exam-mode/analysis/{ticket}/usage", headers=machine)

    assert posted.status_code == 204
    assert read.status_code == 200
    assert read.json() == {"day": T0.date().isoformat(), "micro_usd": 700, "calls": 1}
    assert _usage_of(db, ana_id) == (700, 1)
    assert _usage_of(db, bo_id) == (0, 0)


def test_other_user_token_on_leased_question_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, Any]
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _, bo = bearer_and_user(db, "bo")
    _queue_question(client, ana)
    ticket = client.get("/exam-mode/analysis/next", headers=_machine(cfg)).json()["ticket"]

    posted = client.post(
        f"/exam-mode/analysis/{ticket}/usage", json={"micro_usd": 300}, headers=bo
    )
    read = client.get(f"/exam-mode/analysis/{ticket}/usage", headers=bo)

    assert posted.status_code == 404
    assert read.status_code == 404
    assert _usage_of(db, ana_id) == (0, 0)


def test_owner_token_on_own_leased_question_is_accepted(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, Any]
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _queue_question(client, ana)
    ticket = client.get("/exam-mode/analysis/next", headers=_machine(cfg)).json()["ticket"]

    posted = client.post(
        f"/exam-mode/analysis/{ticket}/usage", json={"micro_usd": 300}, headers=ana
    )

    assert posted.status_code == 204
    assert _usage_of(db, ana_id) == (300, 1)


def test_unleased_question_usage_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, Any]
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _queue_question(client, ana)

    posted = client.post(
        "/exam-mode/analysis/999/usage", json={"micro_usd": 300}, headers=_machine(cfg)
    )

    assert posted.status_code == 404
    assert _usage_of(db, ana_id) == (0, 0)
