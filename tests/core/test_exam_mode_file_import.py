"""Exam file import: the text is queued, the preview is kept in RAM and matched read-only, and only confirm writes.

Against a real migrated Postgres. The clock is controlled: the import route's `request_time` is patched, so no test
sleeps. The lane and the preview store are dependencies, overridden per test. No test logs the sentinel text.
"""

from __future__ import annotations

import logging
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
from kata_core.storage.concepts import create_concept
from kata_core.storage.taxonomy import ensure_category
from kata_core.exam_mode.file_import import (
    ImportFileError,
    PreviewStore,
    build_preview,
    complete_import,
    question_outcome,
    store_from_config,
    validate_output,
)
from kata_core.exam_mode.lane import (
    DEFAULT_MAX_ATTEMPTS,
    KIND_IMPORT,
    KIND_SIGNAL,
    QUESTION_KINDS,
    AnalysisLane,
    LaneItem,
)
from kata_core.exam_mode.matching import short_name
from support.oidc import FakeOidcValidator, bearer_for
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)
SENTINEL = "SENTINEL-EXAM-FILE-TEXT-7731"
TABLES = ("exam_mode_session", "exam_mode_signal", "concepts", "marks")
IMPORT_URL = "/exam-mode/import"


def _user_id(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _snapshot(db: ScratchDatabase) -> dict[str, int]:
    with db.connect() as conn:
        return {
            table: int(conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0])
            for table in TABLES
        }


def _rows_text(db: ScratchDatabase) -> str:
    """Every row of every exam table and of concepts, as text: a sentinel found here is stored."""
    parts: list[str] = []
    with db.connect() as conn:
        for table in TABLES:
            for row in conn.execute(f"SELECT row_to_json(t)::text FROM {table} t").fetchall():
                parts.append(str(row[0]))
    return "\n".join(parts)


def _file_text(question_count: int = 3) -> str:
    """A file's text. The sentinel is in the question text, so a test can find it wherever it lands."""
    questions = [
        f'{{"question": "{SENTINEL} {n}", "choices": ["a", "b"], "answer": "a", "correct": true}}'
        for n in range(question_count)
    ]
    return '{"title": "Biology", "questions": [' + ", ".join(questions) + "]}"


def _output(question_count: int = 3) -> dict[str, Any]:
    return {
        "title": "Biology",
        "questions": [
            {"question": f"Q{n}?", "choices": ["x", "y"], "answer": "x", "correct": n % 2 == 0}
            for n in range(question_count)
        ],
    }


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


def _post_file(http: TestClient, headers: dict[str, str], text: str) -> Any:
    return http.post(IMPORT_URL, content=text, headers={**headers, "Content-Type": "text/plain"})


def test_post_queues_import_item_and_returns_ticket(
    http: TestClient, db: ScratchDatabase, lane: AnalysisLane, clock: dict[str, datetime]
) -> None:
    headers = bearer_for(db, "alice")
    response = _post_file(http, headers, _file_text())
    assert response.status_code == 202
    assert response.json()["status"] == "pending"
    assert lane.size() == 1
    item = lane.lease(clock["now"].timestamp())
    assert item is not None
    assert item.kind == KIND_IMPORT
    assert item.ticket == response.json()["ticket"]
    assert item.text == _file_text()


def test_post_over_cap_is_413_by_length_and_by_stream(
    http: TestClient, db: ScratchDatabase, cfg: Config, lane: AnalysisLane
) -> None:
    headers = bearer_for(db, "alice")
    cap = int(cfg.get("exam_mode", "max_import_chars"))
    by_length = _post_file(http, headers, "x" * (cap + 1))
    assert by_length.status_code == 413

    def _chunks() -> Iterator[bytes]:
        for _ in range(cap // 1000 + 2):
            yield b"y" * 1000

    streamed = http.post(IMPORT_URL, content=_chunks(), headers=headers)
    assert streamed.status_code == 413
    assert lane.size() == 0


def test_preview_writes_no_row_before_confirm_and_sentinel_is_stored_nowhere(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    headers = bearer_for(db, "alice")
    ticket = _post_file(http, headers, _file_text()).json()["ticket"]
    before = _snapshot(db)
    with db.connect() as conn:
        complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), _output(), clock["now"].timestamp()
        )
    assert _snapshot(db) == before
    pending_or_ready = http.get(f"{IMPORT_URL}/{ticket}", headers=headers)
    assert pending_or_ready.status_code == 200
    assert "preview" in pending_or_ready.json()
    assert SENTINEL not in _rows_text(db)
    assert SENTINEL not in caplog.text


def test_preview_states_pending_ready_other_user_and_expired(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    alice = bearer_for(db, "alice")
    bob = bearer_for(db, "bob")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    assert http.get(f"{IMPORT_URL}/{ticket}", headers=alice).status_code == 202
    with db.connect() as conn:
        complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), _output(), clock["now"].timestamp()
        )
    assert http.get(f"{IMPORT_URL}/{ticket}", headers=bob).status_code == 404
    assert http.get(f"{IMPORT_URL}/{ticket}", headers=alice).status_code == 200
    ttl = int(cfg.get("exam_mode", "preview_ttl_seconds"))
    clock["now"] = T0 + timedelta(seconds=ttl)
    assert http.get(f"{IMPORT_URL}/{ticket}", headers=alice).status_code == 410


def test_confirm_saves_kept_questions_and_repeat_returns_same_id(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    alice = bearer_for(db, "alice")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    with db.connect() as conn:
        complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), _output(), clock["now"].timestamp()
        )
    url = f"{IMPORT_URL}/{ticket}/confirm"
    first = http.post(url, json={"positions": [0, 2]}, headers=alice)
    assert first.status_code == 200
    session_id = first.json()["session_id"]
    again = http.post(url, json={"positions": [1]}, headers=alice)
    assert again.status_code == 200
    assert again.json()["session_id"] == session_id
    with db.connect() as conn:
        session = conn.execute(
            "SELECT ended_at IS NOT NULL, end_reason FROM exam_mode_session WHERE id = %s",
            (session_id,),
        ).fetchone()
        signals = conn.execute(
            "SELECT position, status FROM exam_mode_signal WHERE session_id = %s ORDER BY position",
            (session_id,),
        ).fetchall()
    assert session == (True, "button")
    assert signals == [(0, "analysed"), (2, "analysed")]


def test_confirm_rejects_positions_outside_preview(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    alice = bearer_for(db, "alice")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    with db.connect() as conn:
        complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), _output(), clock["now"].timestamp()
        )
    url = f"{IMPORT_URL}/{ticket}/confirm"
    assert http.post(url, json={"positions": [7]}, headers=alice).status_code == 422
    assert http.post(url, json={"positions": [0, 0]}, headers=alice).status_code == 422
    assert http.post(url, json={"positions": []}, headers=alice).status_code == 422


def test_validate_output_enforces_caps(cfg: Config) -> None:
    max_questions = int(cfg.get("exam_mode", "max_import_questions"))
    max_choices = int(cfg.get("exam_mode", "max_choices_per_question"))
    too_many = {"title": "T", "questions": _output(max_questions + 1)["questions"]}
    with pytest.raises(ImportFileError):
        validate_output(too_many, cfg)
    many_choices = _output(1)
    many_choices["questions"][0]["choices"] = ["c"] * (max_choices + 1)
    with pytest.raises(ImportFileError):
        validate_output(many_choices, cfg)
    bad_flag = _output(1)
    bad_flag["questions"][0]["correct"] = "yes"
    with pytest.raises(ImportFileError):
        validate_output(bad_flag, cfg)
    assert validate_output(_output(2), cfg)["questions"][1]["position"] == 1


def test_pending_ticket_past_its_ttl_reads_410(
    http: TestClient, db: ScratchDatabase, cfg: Config, clock: dict[str, datetime]
) -> None:
    alice = bearer_for(db, "alice")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    ttl = int(cfg.get("exam_mode", "preview_ttl_seconds"))
    clock["now"] = T0 + timedelta(seconds=ttl)
    assert http.get(f"{IMPORT_URL}/{ticket}", headers=alice).status_code == 410


def test_dropped_imports_free_the_store_for_a_new_post(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    lane: AnalysisLane,
    clock: dict[str, datetime],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(analysis_routes, "_now", lambda: clock["now"])
    alice = bearer_for(db, "alice")
    max_items = int(cfg.get("exam_mode", "preview_max_items"))
    for _ in range(max_items):
        assert _post_file(http, alice, _file_text()).status_code == 202
    assert _post_file(http, alice, _file_text()).status_code == 503
    # The lane fixture leases for 120 seconds. Each expired lease spends an attempt; past the cap the
    # lane drops the import, and the next route call discards its ticket. Three cycles stay under the TTL.
    for _ in range(DEFAULT_MAX_ATTEMPTS + 1):
        clock["now"] += timedelta(seconds=121)
        for _ in range(max_items):
            http.get("/exam-mode/analysis/next?import_items=true", headers=alice)
    assert _post_file(http, alice, _file_text()).status_code == 202


def test_store_is_capped_and_frees_an_expired_ticket() -> None:
    store = PreviewStore(max_items=1, ttl_seconds=10)
    assert store.put_pending(1, 1, 0.0)
    assert not store.put_pending(2, 1, 0.0)
    assert store.complete(1, {"questions": []}, 0.0)
    expired = store.get(1, 1, 10.0)
    assert expired is not None
    assert expired.state == "expired"
    assert store.put_pending(2, 1, 10.0)


def test_next_lease_skips_import_items_and_leases_questions() -> None:
    lane = AnalysisLane(max_items=5, lease_seconds=60.0)
    import_item = LaneItem(
        ticket=1, user_id=1, session_id=0, position=0, text="file", choices=(), kind=KIND_IMPORT
    )
    question = LaneItem(
        ticket=2, user_id=1, session_id=9, position=0, text="q", choices=("a",), kind=KIND_SIGNAL
    )
    assert lane.put(import_item, 0.0)
    assert lane.put(question, 0.0)
    leased = lane.lease(0.0, 1, QUESTION_KINDS)
    assert leased is not None
    assert leased.ticket == 2
    assert lane.lease(0.0, 1, QUESTION_KINDS) is None


def test_mark_confirmed_after_tombstone_dropped_does_not_raise() -> None:
    store = PreviewStore(max_items=1, ttl_seconds=10.0)
    assert store.put_pending(1, 1, 0.0)
    assert store.complete(1, {"questions": []}, 0.0)
    entry = store.get(1, 1, 5.0)
    assert entry is not None
    # The ttl passes and a new ticket takes the room: the expired ticket is dropped.
    assert store.put_pending(2, 1, 10.0)
    store.mark_confirmed(entry, 7)
    assert store.get(1, 1, 10.0) is None


def test_worker_output_for_an_import_item_makes_the_ready_preview(
    http: TestClient,
    db: ScratchDatabase,
    clock: dict[str, datetime],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(analysis_routes, "_now", lambda: clock["now"])
    alice = bearer_for(db, "alice")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    # The worker leases the import through the analysis next route, with the import flag.
    leased_out = http.get("/exam-mode/analysis/next?import_items=true", headers=alice)
    assert leased_out.status_code == 200
    assert leased_out.json()["ticket"] == ticket
    assert leased_out.json()["kind"] == KIND_IMPORT
    posted = http.post(f"/exam-mode/analysis/{ticket}/output", json=_output(), headers=alice)
    assert posted.status_code == 204
    ready = http.get(f"{IMPORT_URL}/{ticket}", headers=alice)
    assert ready.status_code == 200
    assert ready.json()["preview"]["title"] == "Biology"
    assert len(ready.json()["preview"]["questions"]) == 3


def test_plain_next_hands_out_no_import_item(
    http: TestClient,
    db: ScratchDatabase,
    clock: dict[str, datetime],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(analysis_routes, "_now", lambda: clock["now"])
    alice = bearer_for(db, "alice")
    _post_file(http, alice, _file_text())
    # A question lease never takes an import: with only an import queued, the plain next is 204.
    assert http.get("/exam-mode/analysis/next", headers=alice).status_code == 204


def test_import_output_that_fails_validation_is_422_and_the_ticket_is_gone(
    http: TestClient,
    db: ScratchDatabase,
    lane: AnalysisLane,
    clock: dict[str, datetime],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(analysis_routes, "_now", lambda: clock["now"])
    alice = bearer_for(db, "alice")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    lane.lease(clock["now"].timestamp(), _user_id(db, "alice"), frozenset({KIND_IMPORT}))
    posted = http.post(
        f"/exam-mode/analysis/{ticket}/output", json={"questions": []}, headers=alice
    )
    assert posted.status_code == 422
    assert http.get(f"{IMPORT_URL}/{ticket}", headers=alice).status_code == 404


def test_a_null_title_is_kept_as_an_empty_title(cfg: Config) -> None:
    checked = validate_output({"title": None, "questions": _output()["questions"]}, cfg)
    assert checked["title"] == ""


def test_an_unmarked_question_with_no_answer_builds_a_preview_with_no_proposed_name(
    db: ScratchDatabase, cfg: Config
) -> None:
    bearer_for(db, "alice")
    unmarked = {
        "question": "Which port is HTTP?",
        "choices": ["80", "443"],
        "answer": "",
        "correct": False,
    }
    checked = validate_output({"title": "", "questions": [unmarked]}, cfg)
    with db.connect() as conn:
        preview = build_preview(conn, _user_id(db, "alice"), checked)
    item = preview["questions"][0]
    assert item["answer"] == ""
    assert item["concept_ids"] == []
    assert item["proposed_names"] == []


def test_a_confirmed_unmarked_question_is_stored_as_unsure_not_wrong(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    alice = bearer_for(db, "alice")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    unmarked = {
        "question": "Which port is HTTP?",
        "choices": ["80"],
        "answer": "",
        "correct": False,
    }
    output = {"title": "", "questions": [unmarked]}
    with db.connect() as conn:
        complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), output, clock["now"].timestamp()
        )
    confirmed = http.post(f"{IMPORT_URL}/{ticket}/confirm", json={"positions": [0]}, headers=alice)
    assert confirmed.status_code == 200
    session_id = confirmed.json()["session_id"]
    with db.connect() as conn:
        outcome = conn.execute(
            "SELECT outcome FROM exam_mode_signal WHERE session_id = %s AND position = 0",
            (session_id,),
        ).fetchone()
    assert outcome == ("unsure",)


def test_a_marked_question_with_no_answer_text_is_kept_as_not_correct(cfg: Config) -> None:
    marked = {"question": "Which port is HTTP?", "choices": ["80"], "answer": "", "correct": True}
    checked = validate_output({"title": "", "questions": [marked]}, cfg)
    assert checked["questions"][0]["correct"] is False


def test_a_picked_answer_matching_the_answer_ignoring_case_and_spaces_is_correct(
    cfg: Config,
) -> None:
    item = {
        "question": "2+2?",
        "choices": ["3", "4"],
        "answer": "4",
        "picked": " 4 ",
        "correct": False,
    }
    checked = validate_output({"title": "", "questions": [item]}, cfg)
    assert checked["questions"][0]["correct"] is True
    assert checked["questions"][0]["picked"] == "4"


def test_a_worker_correct_flag_is_overwritten_when_picked_differs(cfg: Config) -> None:
    item = {
        "question": "2+2?",
        "choices": ["3", "4"],
        "answer": "4",
        "picked": "3",
        "correct": True,
    }
    checked = validate_output({"title": "", "questions": [item]}, cfg)
    assert checked["questions"][0]["correct"] is False


def test_a_missing_picked_field_is_read_as_empty(cfg: Config) -> None:
    item = {"question": "2+2?", "choices": ["4"], "answer": "4", "correct": True}
    checked = validate_output({"title": "", "questions": [item]}, cfg)
    assert checked["questions"][0]["picked"] == ""
    assert checked["questions"][0]["correct"] is False


@pytest.mark.parametrize(
    ("answer", "picked", "outcome"),
    [
        pytest.param("4", "4", "likely_right", id="matching-answers-are-right"),
        pytest.param("4", "3", "likely_wrong", id="different-answers-are-wrong"),
        pytest.param("4", "", "unsure", id="no-pick-is-unsure"),
        pytest.param("", "4", "unsure", id="no-answer-is-unsure"),
    ],
)
def test_question_outcome_follows_answer_and_picked(answer: str, picked: str, outcome: str) -> None:
    item = {"answer": answer, "picked": picked, "correct": True}
    assert question_outcome(item) == outcome


def test_a_confirmed_question_with_correct_true_and_no_pick_is_stored_as_unsure(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    alice = bearer_for(db, "alice")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    no_pick = {
        "question": "Which port is HTTP?",
        "choices": ["80"],
        "answer": "80",
        "correct": True,
    }
    with db.connect() as conn:
        complete_import(
            conn,
            store,
            cfg,
            ticket,
            _user_id(db, "alice"),
            {"title": "", "questions": [no_pick]},
            clock["now"].timestamp(),
        )
    confirmed = http.post(f"{IMPORT_URL}/{ticket}/confirm", json={"positions": [0]}, headers=alice)
    assert confirmed.status_code == 200
    session_id = confirmed.json()["session_id"]
    with db.connect() as conn:
        outcome = conn.execute(
            "SELECT outcome FROM exam_mode_signal WHERE session_id = %s AND position = 0",
            (session_id,),
        ).fetchone()
    assert outcome == ("unsure",)
    proposals = http.get(f"/exam-mode/sessions/{session_id}/proposals", headers=alice)
    assert proposals.status_code == 200
    targets = {row["name"]: row["target"] for row in proposals.json()}
    assert targets == {"80": "learning"}
    assert "known" not in [row["target"] for row in proposals.json()]


def test_an_answer_over_max_name_chars_is_kept_and_the_concept_name_is_shortened(
    db: ScratchDatabase, cfg: Config
) -> None:
    max_name = int(cfg.get("exam_mode", "max_name_chars"))
    max_question = int(cfg.get("exam_mode", "max_question_chars"))
    long_answer = ("word " * (max_name // 5 + 2)).strip()
    assert max_name < len(long_answer) <= max_question
    short = short_name(long_answer, max_name)
    bearer_for(db, "alice")
    with db.connect() as conn:
        topic_id = int(
            conn.execute(
                "INSERT INTO topics (category_id, label) VALUES (%s, 'Decorators') RETURNING id",
                (ensure_category(conn, "music"),),
            ).fetchone()[0]
        )
        concept_id = create_concept(conn, topic_id, short)
    item = {
        "question": "Q?",
        "choices": [long_answer],
        "answer": long_answer,
        "picked": long_answer,
        "correct": True,
    }
    checked = validate_output({"title": "Decorators", "questions": [item]}, cfg)
    assert checked["questions"][0]["answer"] == long_answer
    assert checked["name_limit"] == max_name
    with db.connect() as conn:
        preview = build_preview(conn, _user_id(db, "alice"), checked)
    question = preview["questions"][0]
    assert question["concept_ids"] == [concept_id]
    assert question["proposed_names"] == []


def test_a_title_over_max_name_chars_is_kept_shortened_not_refused(cfg: Config) -> None:
    max_name = int(cfg.get("exam_mode", "max_name_chars"))
    long_title = "topic " * max_name
    checked = validate_output({"title": long_title, "questions": _output(1)["questions"]}, cfg)
    assert len(checked["title"]) <= max_name
    assert checked["title"]


def test_preview_matches_a_seeded_concept_and_confirm_shows_it_in_proposals(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
) -> None:
    with db.connect() as conn:
        topic_id = int(
            conn.execute(
                "INSERT INTO topics (category_id, label) VALUES (%s, 'Decorators') RETURNING id",
                (ensure_category(conn, "music"),),
            ).fetchone()[0]
        )
        concept_id = create_concept(conn, topic_id, "generator wrapping")
    alice = bearer_for(db, "alice")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    output = {
        "title": "Decorators",
        "questions": [
            {
                "question": "Q?",
                "choices": ["a", "b"],
                "answer": "generator wrapping",
                "correct": True,
            },
            {"question": "R?", "choices": ["a"], "answer": "no such idea", "correct": False},
        ],
    }
    with db.connect() as conn:
        preview = complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), output, clock["now"].timestamp()
        )
    matched, unknown = preview["questions"]
    assert matched["topic_id"] == topic_id
    assert matched["concept_ids"] == [concept_id]
    assert matched["proposed_names"] == []
    assert unknown["concept_ids"] == []
    assert unknown["proposed_names"] == ["no such idea"]
    confirmed = http.post(f"{IMPORT_URL}/{ticket}/confirm", json={"positions": [0]}, headers=alice)
    assert confirmed.status_code == 200
    session_id = confirmed.json()["session_id"]
    proposals = http.get(f"/exam-mode/sessions/{session_id}/proposals", headers=alice)
    assert proposals.status_code == 200
    assert concept_id in [row["concept_id"] for row in proposals.json()]


def test_confirm_holds_the_confirm_lock_across_the_write(
    http: TestClient,
    db: ScratchDatabase,
    cfg: Config,
    store: PreviewStore,
    clock: dict[str, datetime],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    alice = bearer_for(db, "alice")
    ticket = _post_file(http, alice, _file_text()).json()["ticket"]
    with db.connect() as conn:
        complete_import(
            conn, store, cfg, ticket, _user_id(db, "alice"), _output(), clock["now"].timestamp()
        )
    held_during_write: list[bool] = []
    held_during_mark: list[bool] = []
    original = import_routes.confirm_preview
    original_mark = store.mark_confirmed

    def _recording(*args: Any, **kwargs: Any) -> int:
        held_during_write.append(import_routes._CONFIRM_LOCK.locked())
        return original(*args, **kwargs)

    def _recording_mark(entry: Any, session_id: int) -> None:
        held_during_mark.append(import_routes._CONFIRM_LOCK.locked())
        original_mark(entry, session_id)

    monkeypatch.setattr(import_routes, "confirm_preview", _recording)
    monkeypatch.setattr(store, "mark_confirmed", _recording_mark)
    confirmed = http.post(f"{IMPORT_URL}/{ticket}/confirm", json={"positions": [0]}, headers=alice)
    assert confirmed.status_code == 200
    assert held_during_write == [True]
    assert held_during_mark == [True]
