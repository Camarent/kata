"""Exam mode worker routes: lease a question, post its analysis, give it back.

The clock is controlled: the `_now` of both the session routes and the analysis routes is patched
to read `CLOCK`, so no test sleeps. The lane is a dependency, overridden per test with a lane the
test can read. Each test writes its own rows in the scratch database.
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
from kata_core.api.routes import exam_mode_analysis as analysis_routes
from kata_core.api.routes import exam_mode_import as import_routes
from kata_core.config import Config
from kata_core.exam_mode.file_import import PreviewStore, store_from_config
from kata_core.exam_mode.lane import (
    DEFAULT_MAX_ATTEMPTS,
    KIND_IMPORT,
    KIND_PAGE,
    AnalysisLane,
    LaneItem,
)
from kata_core.storage.exam_mode import SignalRow, insert_signal, list_signals
from support.oidc import FakeOidcValidator, bearer_for
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)
REAL_NOW = datetime.now(UTC)  # the API checks tokens against the real clock
QUESTION = "What does the decorator return when it wraps a generator?"
LEASE_SECONDS = 120
CLOCK: dict[str, datetime] = {"now": T0}


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> dict[str, datetime]:
    monkeypatch.setattr(exam_routes, "request_time", lambda: CLOCK["now"])
    monkeypatch.setattr(analysis_routes, "_now", lambda: CLOCK["now"])
    CLOCK["now"] = T0
    return CLOCK


@pytest.fixture
def lane() -> AnalysisLane:
    return AnalysisLane(max_items=10, lease_seconds=LEASE_SECONDS)


@pytest.fixture
def preview_store(cfg: Config) -> PreviewStore:
    return store_from_config(cfg)


@pytest.fixture
def client(
    db: ScratchDatabase, cfg: Config, lane: AnalysisLane, preview_store: PreviewStore
) -> Iterator[TestClient]:
    app = create_app(cfg)

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    app.dependency_overrides[exam_routes.get_exam_lane] = lambda: lane
    app.dependency_overrides[import_routes.get_preview_store] = lambda: preview_store
    with TestClient(app) as http:
        yield http


def _headers(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    return bearer_for(db, name)


def _capture(client: TestClient, headers: dict[str, str], position: int) -> int:
    """Start a session and record one question at `position`. Returns the session id."""
    started = client.post(
        "/exam-mode/sessions", json={"site_host": "exam.example"}, headers=headers
    )
    assert started.status_code == 200
    session_id: int = started.json()["id"]
    resp = client.post(
        f"/exam-mode/sessions/{session_id}/signals",
        json={"position": position, "question": QUESTION, "choices": ["a", "b"], "picked": 1},
        headers=headers,
    )
    assert resp.status_code == 202
    return session_id


def _signal(db: ScratchDatabase, session_id: int) -> SignalRow:
    with db.connect() as conn:
        rows = list_signals(conn, session_id)
    assert len(rows) == 1
    return rows[0]


def _lease(client: TestClient, headers: dict[str, str]) -> dict[str, Any]:
    resp = client.get("/exam-mode/analysis/next", headers=headers)
    assert resp.status_code == 200
    body: dict[str, Any] = resp.json()
    return body


def _start_session(client: TestClient, headers: dict[str, str]) -> int:
    started = client.post(
        "/exam-mode/sessions", json={"site_host": "exam.example"}, headers=headers
    )
    assert started.status_code == 200
    session_id: int = started.json()["id"]
    return session_id


def _queue_page(
    client: TestClient, headers: dict[str, str], lane: AnalysisLane, session_id: int, text: str
) -> None:
    """Queue one page of `text` for the caller's session, as the page route does."""
    user_id: int = client.get("/auth/me", headers=headers).json()["user_id"]
    item = LaneItem(
        ticket=exam_routes.next_ticket(),
        user_id=user_id,
        session_id=session_id,
        position=0,
        text=text,
        choices=(),
        kind=KIND_PAGE,
    )
    assert lane.put(item, CLOCK["now"].timestamp())


def _page_output(
    client: TestClient, headers: dict[str, str], ticket: int, questions: list[Any]
) -> Any:
    return client.post(
        f"/exam-mode/analysis/{ticket}/output", json={"questions": questions}, headers=headers
    )


def test_page_output_queues_one_pending_signal_and_one_item_per_question_and_drops_the_page(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _start_session(client, headers)
    _queue_page(client, headers, lane, session_id, "page text")
    leased = _lease(client, headers)
    assert leased["question"] == "page text"

    resp = _page_output(
        client,
        headers,
        leased["ticket"],
        [
            {"question": "first?", "choices": ["a", "b"], "picked": 1},
            {"question": "second?", "choices": [], "picked": None},
        ],
    )
    assert resp.status_code == 204
    with db.connect() as conn:
        rows = list_signals(conn, session_id)
    assert [row.status for row in rows] == ["pending", "pending"]
    assert lane.size() == 2
    queued = [_lease(client, headers)["question"], _lease(client, headers)["question"]]
    assert sorted(queued) == ["first?", "second?"]
    assert client.get("/exam-mode/analysis/next", headers=headers).status_code == 204


def test_second_page_output_takes_positions_below_the_first(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _start_session(client, headers)
    _queue_page(client, headers, lane, session_id, "page one")
    _queue_page(client, headers, lane, session_id, "page two")
    for questions in (["q1", "q2"], ["q3"]):
        leased = _lease(client, headers)
        resp = _page_output(
            client,
            headers,
            leased["ticket"],
            [{"question": q, "choices": [], "picked": None} for q in questions],
        )
        assert resp.status_code == 204
    with db.connect() as conn:
        positions = [row.position for row in list_signals(conn, session_id)]
    assert positions == [-3, -2, -1]


def test_page_output_position_conflict_raises_instead_of_returning_204(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _start_session(client, headers)
    _queue_page(client, headers, lane, session_id, "page text")
    leased = _lease(client, headers)
    with db.connect() as conn:
        assert insert_signal(conn, session_id, -1, "pending")
    # Simulate the race: the floor read misses the row that already sits at -1.
    monkeypatch.setattr(analysis_routes, "signal_position_floor", lambda conn, sid: 0)
    with pytest.raises(RuntimeError, match="taken under the session lock"):
        _page_output(
            client,
            headers,
            leased["ticket"],
            [{"question": "lost?", "choices": [], "picked": None}],
        )
    assert lane.size() == 0


def test_page_output_over_fifty_questions_is_422_and_drops_the_page(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _start_session(client, headers)
    _queue_page(client, headers, lane, session_id, "page text")
    leased = _lease(client, headers)
    questions = [{"question": f"q{n}", "choices": [], "picked": None} for n in range(51)]
    resp = _page_output(client, headers, leased["ticket"], questions)
    assert resp.status_code == 422
    with db.connect() as conn:
        assert list_signals(conn, session_id) == []
    assert lane.size() == 0


def test_page_question_over_max_question_chars_is_422_and_drops_the_page(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _start_session(client, headers)
    _queue_page(client, headers, lane, session_id, "page text")
    leased = _lease(client, headers)
    too_long = "x" * (int(cfg.get("exam_mode", "max_question_chars")) + 1)
    resp = _page_output(
        client, headers, leased["ticket"], [{"question": too_long, "choices": [], "picked": None}]
    )
    assert resp.status_code == 422
    with db.connect() as conn:
        assert list_signals(conn, session_id) == []
    assert lane.size() == 0


def test_page_output_with_wrong_shape_is_422_and_drops_the_page(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _start_session(client, headers)
    _queue_page(client, headers, lane, session_id, "page text")
    leased = _lease(client, headers)
    resp = client.post(
        f"/exam-mode/analysis/{leased['ticket']}/output",
        json={"questions": "not a list"},
        headers=headers,
    )
    assert resp.status_code == 422
    with db.connect() as conn:
        assert list_signals(conn, session_id) == []
    assert lane.size() == 0


def test_failed_import_ticket_is_discarded_once_the_lane_drops_it(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    preview_store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    user_id: int = client.get("/auth/me", headers=headers).json()["user_id"]
    ticket = exam_routes.next_ticket()
    # The preview store reads the real clock (the import route's `_now` is not patched), so stamp it with that.
    assert preview_store.put_pending(ticket, user_id, datetime.now(UTC).timestamp())
    item = LaneItem(
        ticket=ticket,
        user_id=user_id,
        session_id=0,
        position=0,
        text="exam file text",
        choices=(),
        kind=KIND_IMPORT,
    )
    assert lane.put(item, CLOCK["now"].timestamp())
    for _ in range(DEFAULT_MAX_ATTEMPTS):
        leased = client.get("/exam-mode/analysis/next?import_items=true", headers=headers)
        assert leased.status_code == 200
        resp = client.post(f"/exam-mode/analysis/{ticket}/fail", headers=headers)
        assert resp.status_code == 204
    assert lane.size() == 0
    assert client.get(f"/exam-mode/import/{ticket}", headers=headers).status_code == 404


def test_bad_import_output_422_detail_is_generic_and_ticket_is_discarded(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    preview_store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    user_id: int = client.get("/auth/me", headers=headers).json()["user_id"]
    ticket = exam_routes.next_ticket()
    assert preview_store.put_pending(ticket, user_id, datetime.now(UTC).timestamp())
    item = LaneItem(
        ticket=ticket,
        user_id=user_id,
        session_id=0,
        position=0,
        text="exam file text",
        choices=(),
        kind=KIND_IMPORT,
    )
    assert lane.put(item, CLOCK["now"].timestamp())
    leased = client.get("/exam-mode/analysis/next?import_items=true", headers=headers)
    assert leased.status_code == 200
    resp = client.post(
        f"/exam-mode/analysis/{ticket}/output", json={"questions": []}, headers=headers
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == "import output is not valid"
    assert "must be" not in resp.json()["detail"]
    assert client.get(f"/exam-mode/import/{ticket}", headers=headers).status_code == 404
    assert lane.size() == 0


def test_next_on_empty_lane_is_204(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = _headers(client, db, cfg, "ana")
    resp = client.get("/exam-mode/analysis/next", headers=headers)
    assert resp.status_code == 204


def test_next_item_carries_the_owner_user_id(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = _headers(client, db, cfg, "ana")
    _capture(client, headers, position=1)
    user_id: int = client.get("/auth/me", headers=headers).json()["user_id"]
    assert _lease(client, headers)["user_id"] == user_id


def test_lease_then_output_writes_the_analysis(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _capture(client, headers, position=3)
    leased = _lease(client, headers)
    assert leased["session_id"] == session_id
    assert leased["position"] == 3
    assert leased["question"] == QUESTION
    assert leased["choices"] == ["a", "b"]
    assert leased["picked"] == 1

    resp = client.post(
        f"/exam-mode/analysis/{leased['ticket']}/output",
        json={"topic": "Decorators", "concepts": ["generator wrapping"], "outcome": "likely_right"},
        headers=headers,
    )
    assert resp.status_code == 204
    row = _signal(db, session_id)
    assert row.status == "analysed"
    assert row.outcome == "likely_right"
    assert row.proposed_topic == "Decorators"
    assert row.proposed_names == ["generator wrapping"]
    assert lane.size() == 0


def test_unknown_concept_lands_in_proposed_names(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _capture(client, headers, position=0)
    leased = _lease(client, headers)
    resp = client.post(
        f"/exam-mode/analysis/{leased['ticket']}/output",
        json={"topic": None, "concepts": ["no such concept"], "outcome": "unsure"},
        headers=headers,
    )
    assert resp.status_code == 204
    row = _signal(db, session_id)
    assert row.topic_id is None
    assert row.concept_ids == []
    assert row.proposed_names == ["no such concept"]
    assert row.outcome == "unsure"


def test_output_for_unknown_ticket_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = _headers(client, db, cfg, "ana")
    resp = client.post(
        "/exam-mode/analysis/999999/output",
        json={"topic": None, "concepts": [], "outcome": "unsure"},
        headers=headers,
    )
    assert resp.status_code == 404


def test_bad_output_body_marks_failed_and_drops_item(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _capture(client, headers, position=1)
    leased = _lease(client, headers)
    resp = client.post(
        f"/exam-mode/analysis/{leased['ticket']}/output",
        json={"topic": None, "concepts": "not a list", "outcome": "unsure"},
        headers=headers,
    )
    assert resp.status_code == 422
    assert _signal(db, session_id).status == "failed"
    assert lane.size() == 0


def test_fail_retries_once_then_marks_failed(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _capture(client, headers, position=2)
    first = _lease(client, headers)
    resp = client.post(f"/exam-mode/analysis/{first['ticket']}/fail", headers=headers)
    assert resp.status_code == 204
    assert _signal(db, session_id).status == "pending"

    second = _lease(client, headers)
    assert second["ticket"] == first["ticket"]
    resp = client.post(f"/exam-mode/analysis/{second['ticket']}/fail", headers=headers)
    assert resp.status_code == 204
    assert _signal(db, session_id).status == "failed"
    assert lane.size() == 0


def test_expired_lease_is_requeued_on_the_injected_clock(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = _headers(client, db, cfg, "ana")
    _capture(client, headers, position=4)
    first = _lease(client, headers)

    CLOCK["now"] = T0 + timedelta(seconds=LEASE_SECONDS + 1)
    again = _lease(client, headers)
    assert again["ticket"] == first["ticket"]


def test_renew_own_leased_ticket_is_204_and_an_expired_lease_is_404(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    _capture(client, headers, position=6)
    leased = _lease(client, headers)
    renew_url = f"/exam-mode/analysis/{leased['ticket']}/renew"

    # Renewed at T0 + 60 s, the lease now runs to T0 + 180 s.
    CLOCK["now"] = T0 + timedelta(seconds=60)
    assert client.post(renew_url, headers=headers).status_code == 204

    CLOCK["now"] = T0 + timedelta(seconds=60 + LEASE_SECONDS + 1)
    assert client.post(renew_url, headers=headers).status_code == 404


def test_renew_by_another_user_is_404(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    ana = _headers(client, db, cfg, "ana")
    bob = _headers(client, db, cfg, "bob")
    _capture(client, ana, position=7)
    leased = _lease(client, ana)

    CLOCK["now"] = T0 + timedelta(seconds=1)
    foreign = client.post(f"/exam-mode/analysis/{leased['ticket']}/renew", headers=bob)
    assert foreign.status_code == 404


def test_final_expired_lease_drop_marks_the_signal_failed(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _capture(client, headers, position=5)
    first = _lease(client, headers)

    # Two lease expiries use up both attempts; the next lane call drops the item.
    CLOCK["now"] = T0 + timedelta(seconds=LEASE_SECONDS + 1)
    second = _lease(client, headers)
    assert second["ticket"] == first["ticket"]
    CLOCK["now"] = T0 + timedelta(seconds=2 * LEASE_SECONDS + 2)
    resp = client.get("/exam-mode/analysis/next", headers=headers)
    assert resp.status_code == 204
    assert _signal(db, session_id).status == "failed"
    assert lane.size() == 0


def test_another_users_item_and_ticket_are_out_of_reach(
    client: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
) -> None:
    owner = _headers(client, db, cfg, "ana")
    other = _headers(client, db, cfg, "bob")
    session_id = _capture(client, owner, position=0)
    assert client.get("/exam-mode/analysis/next", headers=other).status_code == 204
    leased = _lease(client, owner)

    body = {"topic": None, "concepts": [], "outcome": "unsure"}
    assert (
        client.post(
            f"/exam-mode/analysis/{leased['ticket']}/output", json=body, headers=other
        ).status_code
        == 404
    )
    assert (
        client.post(f"/exam-mode/analysis/{leased['ticket']}/fail", headers=other).status_code
        == 404
    )
    assert _signal(db, session_id).status == "pending"
    assert lane.size() == 1


def test_signal_of_an_ended_session_is_still_analysed(
    client: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    headers = _headers(client, db, cfg, "ana")
    session_id = _capture(client, headers, position=0)
    assert client.post(f"/exam-mode/sessions/{session_id}/end", headers=headers).status_code == 200
    leased = _lease(client, headers)
    resp = client.post(
        f"/exam-mode/analysis/{leased['ticket']}/output",
        json={"topic": None, "concepts": [], "outcome": "unsure"},
        headers=headers,
    )
    assert resp.status_code == 204
    assert _signal(db, session_id).status == "analysed"
