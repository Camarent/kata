"""Exam import replies: full JSON and status of each reply, pinned before the response models are typed.

Against a real migrated Postgres. The clock is controlled: `request_time` is patched, so no test sleeps.
The lane and the preview store are dependencies, overridden per test.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from pydantic import ConfigDict
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.api.routes import exam_mode as exam_routes
from kata_core.api.routes import exam_mode_import as import_routes
from kata_core.config import Config
from kata_core.exam_mode.file_import import PreviewStore, complete_import, store_from_config
from kata_core.exam_mode.lane import AnalysisLane
from support.oidc import FakeOidcValidator, bearer_for
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)
IMPORT_URL = "/exam-mode/import"
QUESTION_KEYS = {
    "position",
    "question",
    "choices",
    "answer",
    "picked",
    "correct",
    "topic_id",
    "proposed_topic",
    "concept_ids",
    "proposed_names",
}


def _file_text() -> str:
    questions = [
        f'{{"question": "Q{n}?", "choices": ["x", "y"], "answer": "x", "correct": true}}'
        for n in range(3)
    ]
    return '{"title": "Biology", "questions": [' + ", ".join(questions) + "]}"


def _output() -> dict[str, Any]:
    return {
        "title": "Biology",
        "questions": [
            {
                "question": f"Q{n}?",
                "choices": ["x", "y"],
                "answer": "x",
                "picked": "x",
                "correct": True,
            }
            for n in range(3)
        ],
    }


def _user_id(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (name,)).fetchone()
    assert row is not None
    return int(row[0])


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> dict[str, datetime]:
    now = {"now": T0}
    monkeypatch.setattr(import_routes, "request_time", lambda: now["now"])
    monkeypatch.setattr(exam_routes, "request_time", lambda: now["now"])
    return now


@pytest.fixture
def lane(cfg: Config) -> AnalysisLane:
    return AnalysisLane(max_items=int(cfg.get("exam_mode", "lane_max_items")), lease_seconds=120)


@pytest.fixture
def store(cfg: Config) -> PreviewStore:
    return store_from_config(cfg)


@pytest.fixture
def http(
    db: ScratchDatabase, cfg: Config, lane: AnalysisLane, store: PreviewStore
) -> Iterator[TestClient]:
    app = create_app(cfg)

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    app.dependency_overrides[exam_routes.get_exam_lane] = lambda: lane
    app.dependency_overrides[import_routes.get_preview_store] = lambda: store
    with TestClient(app) as client:
        yield client


def test_post_reply_is_202_with_ticket_and_pending_status_only(
    http: TestClient, db: ScratchDatabase, store: PreviewStore, clock: dict[str, datetime]
) -> None:
    alice = bearer_for(db, "alice")
    resp = http.post(
        IMPORT_URL, content=_file_text(), headers={**alice, "Content-Type": "text/plain"}
    )
    assert resp.status_code == 202
    ticket = resp.json()["ticket"]
    assert store.get(ticket, _user_id(db, "alice"), clock["now"].timestamp()) is not None
    assert resp.json() == {"ticket": ticket, "status": "pending"}


def test_ticket_read_is_202_without_preview_while_pending(
    http: TestClient, db: ScratchDatabase, clock: dict[str, datetime]
) -> None:
    alice = bearer_for(db, "alice")
    ticket = http.post(
        IMPORT_URL, content=_file_text(), headers={**alice, "Content-Type": "text/plain"}
    ).json()["ticket"]
    resp = http.get(f"{IMPORT_URL}/{ticket}", headers=alice)
    assert resp.status_code == 202
    assert resp.json() == {"ticket": ticket, "status": "pending"}


def test_ticket_read_is_200_with_the_whole_preview_when_ready(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    alice = bearer_for(db, "alice")
    ticket = http.post(
        IMPORT_URL, content=_file_text(), headers={**alice, "Content-Type": "text/plain"}
    ).json()["ticket"]
    with db.connect() as conn:
        preview = complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), _output(), clock["now"].timestamp()
        )
    resp = http.get(f"{IMPORT_URL}/{ticket}", headers=alice)
    assert resp.status_code == 200
    # The topic, concept and proposed-name values are what complete_import wrote into the preview.
    assert resp.json() == {"ticket": ticket, "status": "ready", "preview": preview}
    assert set(preview) == {"title", "questions"}
    assert preview["title"] == "Biology"
    assert len(preview["questions"]) == 3
    for position, question in enumerate(preview["questions"]):
        assert set(question) == QUESTION_KEYS
        assert question["position"] == position
        assert question["question"] == f"Q{position}?"
        assert question["choices"] == ["x", "y"]
        assert question["answer"] == "x"
        assert question["correct"] is True


def test_confirm_reply_is_200_with_session_id_only(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    alice = bearer_for(db, "alice")
    ticket = http.post(
        IMPORT_URL, content=_file_text(), headers={**alice, "Content-Type": "text/plain"}
    ).json()["ticket"]
    with db.connect() as conn:
        complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), _output(), clock["now"].timestamp()
        )
    resp = http.post(f"{IMPORT_URL}/{ticket}/confirm", json={"positions": [0, 2]}, headers=alice)
    assert resp.status_code == 200
    with db.connect() as conn:
        row = conn.execute(
            "SELECT id FROM exam_mode_session WHERE user_id = %s", (_user_id(db, "alice"),)
        ).fetchone()
    assert row is not None
    assert resp.json() == {"session_id": int(row[0])}


class _StrictPending(import_routes.ImportPendingOut):
    model_config = ConfigDict(extra="forbid")


class _StrictReady(import_routes.ImportReadyOut):
    model_config = ConfigDict(extra="forbid")


class _StrictConfirmed(import_routes.ImportConfirmedOut):
    model_config = ConfigDict(extra="forbid")


def test_import_replies_validate_against_strict_copies(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    alice = bearer_for(db, "alice")
    posted = http.post(
        IMPORT_URL, content=_file_text(), headers={**alice, "Content-Type": "text/plain"}
    )
    ticket = posted.json()["ticket"]
    assert _StrictPending.model_validate(posted.json()).status == "pending"
    pending = http.get(f"{IMPORT_URL}/{ticket}", headers=alice)
    assert _StrictPending.model_validate(pending.json()).ticket == ticket
    with db.connect() as conn:
        complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), _output(), clock["now"].timestamp()
        )
    ready = http.get(f"{IMPORT_URL}/{ticket}", headers=alice)
    assert _StrictReady.model_validate(ready.json()).preview["title"] == "Biology"
    confirmed = http.post(f"{IMPORT_URL}/{ticket}/confirm", json={"positions": [1]}, headers=alice)
    assert _StrictConfirmed.model_validate(confirmed.json()).session_id > 0


def test_the_import_operations_have_non_empty_2xx_schemas(cfg: Config) -> None:
    spec = create_app(cfg).openapi()
    expected = {
        ("/exam-mode/import", "post", "202"): "ImportPendingOut",
        ("/exam-mode/import/{ticket}", "get", "202"): "ImportPendingOut",
        ("/exam-mode/import/{ticket}", "get", "200"): "ImportReadyOut",
        ("/exam-mode/import/{ticket}/confirm", "post", "200"): "ImportConfirmedOut",
    }
    for (path, method, status), model in expected.items():
        responses = spec["paths"][path][method]["responses"]
        schema = responses[status]["content"]["application/json"]["schema"]
        assert schema == {"$ref": f"#/components/schemas/{model}"}
    assert "200" not in spec["paths"]["/exam-mode/import"]["post"]["responses"]
