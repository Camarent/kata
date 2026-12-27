"""Exam-mode proposal routes: 409 while open, the list after the end, confirm and dismiss, 422 and 404.

The clock is controlled: both routes' `_now` read `CLOCK`, so no test sleeps. Signals are written
straight to the scratch database; the sessions are started and ended through the API.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.api.routes import exam_mode as exam_routes
from kata_core.api.routes import exam_mode_proposals as proposal_routes
from kata_core.config import Config
from kata_core.storage.concepts import create_concept
from kata_core.storage.exam_mode import insert_signal, mark_signal
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.oidc import FakeOidcValidator, bearer_for
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)
REAL_NOW = datetime.now(UTC)  # the API checks tokens against the real clock
CLOCK: dict[str, datetime] = {"now": T0}


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> dict[str, datetime]:
    monkeypatch.setattr(exam_routes, "request_time", lambda: CLOCK["now"])
    monkeypatch.setattr(proposal_routes, "_now", lambda: CLOCK["now"])
    CLOCK["now"] = T0
    return CLOCK


@pytest.fixture
def client(db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]) -> Iterator[TestClient]:
    app = create_app(cfg)

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    with TestClient(app) as http:
        yield http


def _headers(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    return bearer_for(db, name)


def _start(client: TestClient, headers: dict[str, str]) -> int:
    resp = client.post("/exam-mode/sessions", json={"site_host": "exam.example"}, headers=headers)
    assert resp.status_code == 200
    session_id: int = resp.json()["id"]
    return session_id


def _end(client: TestClient, headers: dict[str, str], session_id: int) -> None:
    resp = client.post(f"/exam-mode/sessions/{session_id}/end", headers=headers)
    assert resp.status_code == 200


def _topic(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        category = ensure_category(conn, "exam-proposal-routes")
        return ensure_topic(conn, category, "Routes Topic", owner_user_id=None)


def _concept(db: ScratchDatabase, topic_id: int, label: str) -> int:
    with db.connect() as conn:
        return create_concept(conn, topic_id, label, owner_user_id=None)


def _signal(
    db: ScratchDatabase,
    session_id: int,
    position: int,
    outcome: str,
    topic_id: int | None,
    concept_ids: list[int],
    proposed_names: list[str],
) -> None:
    with db.connect() as conn:
        insert_signal(conn, session_id, position, "pending")
        mark_signal(
            conn,
            session_id,
            position,
            "analysed",
            topic_id,
            None,
            concept_ids,
            proposed_names,
            outcome,
            T0,
        )


def _status_only(db: ScratchDatabase, session_id: int, position: int, status: str) -> None:
    with db.connect() as conn:
        insert_signal(conn, session_id, position, status)


def _concept_count(db: ScratchDatabase, topic_id: int, label: str) -> int:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT count(*) FROM concepts WHERE topic_id = %s AND lower(label) = lower(%s)",
            (topic_id, label),
        ).fetchone()
    assert row is not None
    return int(row[0])


def test_list_while_open_is_409(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _headers(client, db, cfg, "open-owner")
    session_id = _start(client, headers)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals", headers=headers)

    assert resp.status_code == 409


def test_list_after_end_groups_by_key(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _headers(client, db, cfg, "grouper")
    topic = _topic(db)
    existing = _concept(db, topic, "Ownership")
    session_id = _start(client, headers)
    _signal(db, session_id, 1, "likely_wrong", topic, [existing], ["Borrowing"])
    _signal(db, session_id, 2, "unsure", None, [], ["Borrowing"])
    _end(client, headers, session_id)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals", headers=headers)

    assert resp.status_code == 200
    keys = [item["key"] for item in resp.json()]
    assert keys == [f"concept:{existing}", f"name:{topic}:borrowing", "name:0:borrowing"]
    assert all(item["decision"] is None for item in resp.json())


def test_list_settles_idle_session_first(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "idle-owner")
    topic = _topic(db)
    session_id = _start(client, headers)
    _signal(db, session_id, 1, "unsure", topic, [], ["Traits"])
    timeout = int(cfg.get("exam_mode", "idle_timeout_seconds"))
    CLOCK["now"] = T0 + timedelta(seconds=timeout)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals", headers=headers)

    assert resp.status_code == 200
    assert [item["key"] for item in resp.json()] == [f"name:{topic}:traits"]


def test_why_while_open_is_409(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _headers(client, db, cfg, "why-open-owner")
    session_id = _start(client, headers)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals/why", headers=headers)

    assert resp.status_code == 409


def test_why_other_users_session_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    owner = _headers(client, db, cfg, "why-owner")
    intruder = _headers(client, db, cfg, "why-intruder")
    session_id = _start(client, owner)
    _end(client, owner, session_id)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals/why", headers=intruder)

    assert resp.status_code == 404


def test_why_is_no_questions_when_session_has_no_signal(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "why-empty")
    session_id = _start(client, headers)
    _end(client, headers, session_id)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals/why", headers=headers)

    assert resp.json() == {"reason": "no_questions"}


def test_why_is_pending_when_signals_wait_for_analysis(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "why-pending")
    session_id = _start(client, headers)
    _status_only(db, session_id, 1, "pending")
    _end(client, headers, session_id)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals/why", headers=headers)

    assert resp.json() == {"reason": "pending"}


def test_why_is_not_analysed_when_signals_failed_or_skipped(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "why-not-analysed")
    session_id = _start(client, headers)
    _status_only(db, session_id, 1, "failed")
    _status_only(db, session_id, 2, "skipped")
    _end(client, headers, session_id)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals/why", headers=headers)

    assert resp.json() == {"reason": "not_analysed"}


def test_why_is_no_concepts_when_analysed_signals_yield_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "why-no-concepts")
    topic = _topic(db)
    session_id = _start(client, headers)
    _signal(db, session_id, 1, "unknown", topic, [], [])
    _end(client, headers, session_id)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals/why", headers=headers)

    assert resp.json() == {"reason": "no_concepts"}


def test_why_is_null_when_proposals_exist(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "why-has-proposals")
    topic = _topic(db)
    session_id = _start(client, headers)
    _signal(db, session_id, 1, "unsure", topic, [], ["Generics"])
    _end(client, headers, session_id)

    resp = client.get(f"/exam-mode/sessions/{session_id}/proposals/why", headers=headers)

    assert resp.json() == {"reason": None}


def test_confirm_twice_returns_same_decision_and_one_concept(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "creator")
    topic = _topic(db)
    session_id = _start(client, headers)
    _signal(db, session_id, 1, "likely_wrong", topic, [], ["Lifetimes"])
    _end(client, headers, session_id)
    body = {"key": f"name:{topic}:lifetimes", "topic_id": topic}
    url = f"/exam-mode/sessions/{session_id}/proposals/confirm"

    first = client.post(url, json=body, headers=headers)
    second = client.post(url, json=body, headers=headers)

    assert first.status_code == 200
    assert first.json()["decision"] == "confirmed"
    assert first.json()["concept_id"] is not None
    assert second.json() == first.json()
    assert _concept_count(db, topic, "Lifetimes") == 1


def test_dismiss_then_confirm_keeps_the_dismissal(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "dismisser")
    topic = _topic(db)
    existing = _concept(db, topic, "Closures")
    session_id = _start(client, headers)
    _signal(db, session_id, 1, "unsure", topic, [existing], [])
    _end(client, headers, session_id)
    key = f"concept:{existing}"

    dismissed = client.post(
        f"/exam-mode/sessions/{session_id}/proposals/dismiss", json={"key": key}, headers=headers
    )
    confirmed = client.post(
        f"/exam-mode/sessions/{session_id}/proposals/confirm", json={"key": key}, headers=headers
    )
    listed = client.get(f"/exam-mode/sessions/{session_id}/proposals", headers=headers)

    assert dismissed.status_code == 200
    assert dismissed.json() == {"decision": "dismissed", "concept_id": None}
    assert confirmed.json() == dismissed.json()
    assert listed.json()[0]["decision"] == {"decision": "dismissed", "concept_id": None}


def test_confirm_name_without_topic_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "no-topic")
    session_id = _start(client, headers)
    _signal(db, session_id, 1, "likely_wrong", None, [], ["Traits"])
    _end(client, headers, session_id)

    resp = client.post(
        f"/exam-mode/sessions/{session_id}/proposals/confirm",
        json={"key": "name:0:traits"},
        headers=headers,
    )

    assert resp.status_code == 422


def test_dismiss_name_without_topic_is_200(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _headers(client, db, cfg, "dismiss-no-topic")
    session_id = _start(client, headers)
    _signal(db, session_id, 1, "likely_wrong", None, [], ["Traits"])
    _end(client, headers, session_id)

    resp = client.post(
        f"/exam-mode/sessions/{session_id}/proposals/dismiss",
        json={"key": "name:0:traits"},
        headers=headers,
    )

    assert resp.status_code == 200
    assert resp.json() == {"decision": "dismissed", "concept_id": None}


def test_other_users_session_is_404(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    owner = _headers(client, db, cfg, "session-owner")
    other = _headers(client, db, cfg, "session-stranger")
    topic = _topic(db)
    session_id = _start(client, owner)
    _signal(db, session_id, 1, "unsure", topic, [], ["Generics"])
    _end(client, owner, session_id)

    listed = client.get(f"/exam-mode/sessions/{session_id}/proposals", headers=other)
    confirmed = client.post(
        f"/exam-mode/sessions/{session_id}/proposals/confirm",
        json={"key": f"name:{topic}:generics", "topic_id": topic},
        headers=other,
    )
    dismissed = client.post(
        f"/exam-mode/sessions/{session_id}/proposals/dismiss",
        json={"key": f"name:{topic}:generics"},
        headers=other,
    )

    assert listed.status_code == 404
    assert confirmed.status_code == 404
    assert dismissed.status_code == 404
