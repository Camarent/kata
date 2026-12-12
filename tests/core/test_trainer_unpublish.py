"""course.unpublish job kind: the delete route queues it, the handler deletes the course upstream.

The fake answers `LearnClient` through `httpx.Client`; tokens come from a fake TokenSource.
The route tests check that the request itself makes no upstream call.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.jobs.queue import Job
from kata_core.learn import client as learn_client
from kata_core.trainer import unpublish
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

LEARN_URL = "https://learn.test"


class FakeLearn:
    """Answers the learn platform's calls with `status`, or raises `exc`; records each (method, url)."""

    def __init__(self, status: int = 200, exc: Exception | None = None) -> None:
        self.status = status
        self.exc = exc
        self.seen: list[tuple[str, str]] = []

    def request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        self.seen.append((method, url))
        if self.exc is not None:
            raise self.exc
        return httpx.Response(self.status, json={})


class FakeTokenSource:
    def __init__(
        self, cfg: Config, client_id: str, scope: str, resource: str, **kwargs: Any
    ) -> None:
        self.scope = scope

    def get(self) -> str:
        return "tok"


def _learn_cfg(cfg: Config, base_url: str) -> Config:
    learn = {**cfg.sections["learn_api"], "base_url": base_url}
    return Config(sections={**cfg.sections, "learn_api": learn})


def _fake_http(monkeypatch: pytest.MonkeyPatch, fake: FakeLearn) -> None:
    monkeypatch.setattr(
        learn_client.httpx,
        "Client",
        lambda *args, **kwargs: SimpleNamespace(request=fake.request, close=lambda: None),
    )
    monkeypatch.setattr(learn_client, "TokenSource", FakeTokenSource)


def _unpublish_job(learn_id: str) -> Job:
    return Job(
        id=1,
        user_id=1,
        payload=json.dumps({"learn_id": learn_id}),
        status="leased",
        lease_expires_at=None,
        attempts=1,
        result_topic_id=None,
        kind=unpublish.KIND,
        output=None,
    )


def _shared_topic(client: TestClient, headers: dict[str, str], label: str) -> int:
    resp = client.post("/topics", json={"category": "lang", "label": label}, headers=headers)
    assert resp.status_code == 200
    topic_id: int = resp.json()["id"]
    return topic_id


def _concept(client: TestClient, headers: dict[str, str], topic_id: int, label: str) -> int:
    resp = client.post("/concepts", json={"topic_id": topic_id, "label": label}, headers=headers)
    assert resp.status_code == 200
    concept_id: int = resp.json()["id"]
    return concept_id


def _course(client: TestClient, db: ScratchDatabase, cfg: Config) -> tuple[dict[str, str], int]:
    """Create one course for user `ana` with learn off; return her bearer header and the course id."""
    headers = bearer_for(db, "ana")
    topic = _shared_topic(client, headers, "Python")
    body = {"title": "lists", "concept_ids": [_concept(client, headers, topic, "lists")]}
    resp = client.post("/v1/courses", json=body, headers=headers)
    assert resp.status_code == 202, resp.text
    course_id: int = resp.json()["id"]
    return headers, course_id


def _unpublish_payloads(db: ScratchDatabase) -> list[dict[str, Any]]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT payload FROM jobs WHERE kind = %s", (unpublish.KIND,)
        ).fetchall()
    return [json.loads(row[0]) for row in rows]


def test_delete_route_queues_one_unpublish_job_and_makes_no_http_call(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers, course_id = _course(client, db, cfg)
    with db.connect() as conn:
        learn_id = conn.execute(
            "SELECT learn_course_id FROM course WHERE id = %s", (course_id,)
        ).fetchone()
    assert learn_id is not None and learn_id[0] is not None
    fake = FakeLearn()
    _fake_http(monkeypatch, fake)
    client.app.state.cfg = _learn_cfg(cfg, LEARN_URL)

    resp = client.delete(f"/v1/courses/{course_id}", headers=headers)

    assert resp.status_code == 204
    assert _unpublish_payloads(db) == [{"learn_id": learn_id[0]}]
    assert fake.seen == []


def test_delete_route_queues_no_job_when_learn_is_off(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers, course_id = _course(client, db, cfg)

    resp = client.delete(f"/v1/courses/{course_id}", headers=headers)

    assert resp.status_code == 204
    assert _unpublish_payloads(db) == []


def test_delete_route_queues_no_job_when_learn_course_id_is_null(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers, course_id = _course(client, db, cfg)
    with db.connect() as conn:
        conn.execute("UPDATE course SET learn_course_id = NULL WHERE id = %s", (course_id,))
    client.app.state.cfg = _learn_cfg(cfg, LEARN_URL)

    resp = client.delete(f"/v1/courses/{course_id}", headers=headers)

    assert resp.status_code == 204
    assert _unpublish_payloads(db) == []


def test_handler_deletes_course_by_learn_id_url(
    db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    learn_cfg = _learn_cfg(cfg, LEARN_URL)
    fake = FakeLearn(status=200)
    _fake_http(monkeypatch, fake)
    monkeypatch.setattr(unpublish, "process_config", lambda: learn_cfg)

    with db.connect() as conn:
        unpublish.handle(conn, _unpublish_job("kata-7"))

    assert fake.seen == [("DELETE", f"{LEARN_URL}/api/v1/courses/kata-7")]


def test_handler_upstream_500_does_not_raise(
    db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    learn_cfg = _learn_cfg(cfg, LEARN_URL)
    fake = FakeLearn(status=500)
    _fake_http(monkeypatch, fake)
    monkeypatch.setattr(unpublish, "process_config", lambda: learn_cfg)

    with db.connect() as conn:
        unpublish.handle(conn, _unpublish_job("kata-7"))

    assert [method for method, _ in fake.seen] == ["DELETE"]


def test_handler_network_failure_does_not_raise(
    db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    learn_cfg = _learn_cfg(cfg, LEARN_URL)
    fake = FakeLearn(exc=httpx.ConnectError("refused"))
    _fake_http(monkeypatch, fake)
    monkeypatch.setattr(unpublish, "process_config", lambda: learn_cfg)

    with db.connect() as conn:
        unpublish.handle(conn, _unpublish_job("kata-7"))

    assert [method for method, _ in fake.seen] == ["DELETE"]


def test_handler_rejects_payload_without_learn_id(
    db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeLearn()
    _fake_http(monkeypatch, fake)
    job = Job(
        id=2,
        user_id=1,
        payload=json.dumps({"course_id": 7}),
        status="leased",
        lease_expires_at=None,
        attempts=1,
        result_topic_id=None,
        kind=unpublish.KIND,
        output=None,
    )

    with db.connect() as conn, pytest.raises(ValueError, match="learn_id"):
        unpublish.handle(conn, job)
    assert fake.seen == []
