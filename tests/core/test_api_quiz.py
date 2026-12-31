"""API quiz routes: request a source, serve the mini quiz, apply the answer, against a real migrated Postgres."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, date, datetime
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.config import Config
from kata_core.planning.goals_store import add_source, create_goal
from kata_core.planning.tracks_store import create_track
from kata_core.storage.concepts import set_concept_mark
from kata_core.storage.quiz import put_questions, put_source
from psycopg.types.json import Jsonb
from kata_core.storage.quiz_sources import (
    MAX_PENDING_SOURCES,
    TRUSTED,
    ensure_seeded,
    list_source_rows,
    request_pending,
    set_source_status,
)
from support.learning import mark_of
from support.oidc import FakeOidcValidator, bearer_for
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock
ALLOWED_URL = "https://docs.python.org/3/library/json.html"
TIER_2_URL = "https://example.org/secondary/json.html"
LICENCE = "Python Software Foundation License (https://docs.python.org/3/license.html)"


def _token_for(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    """Create user `name`, sign in the user, return the bearer header for it."""
    return bearer_for(db, name)


def _user_id(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _seed_defaults(db: ScratchDatabase, name: str) -> None:
    """Trust the default sources for user `name`, as the first /quiz/sources call does."""
    with db.connect() as conn:
        ensure_seeded(conn, _user_id(db, name))


def _trust(db: ScratchDatabase, name: str, host: str) -> None:
    """Ask for `host` as a pending source for user `name`, then mark it trusted, as the owner does."""
    user_id = _user_id(db, name)
    with db.connect() as conn:
        request_pending(conn, user_id, host)
        row_id = next(
            row_id for row_id, source in list_source_rows(conn, user_id) if source.host == host
        )
        set_source_status(conn, user_id, row_id, TRUSTED)


def _topic(client: TestClient, headers: dict[str, str]) -> int:
    resp = client.post("/topics", json={"category": "lang", "label": "python"}, headers=headers)
    assert resp.status_code == 200
    topic_id: int = resp.json()["id"]
    return topic_id


def _concept(client: TestClient, headers: dict[str, str], topic_id: int, label: str) -> int:
    resp = client.post("/concepts", json={"topic_id": topic_id, "label": label}, headers=headers)
    assert resp.status_code == 200
    concept_id: int = resp.json()["id"]
    return concept_id


def _seed_question(
    db: ScratchDatabase,
    question: str = "Which call parses JSON?",
    answer_index: int = 1,
    owner: str = "ana",
) -> int:
    """Cache one question of user `owner` from a tier 1 source; return its id."""
    with db.connect() as conn:
        source_id = put_source(conn, ALLOWED_URL, 1, LICENCE, None, "a" * 64)
        put_questions(
            conn,
            source_id,
            [
                {
                    "question": question,
                    "choices": ["dump", "loads", "parse", "read"],
                    "answer_index": answer_index,
                    "quote": "json.loads parses a string.",
                }
            ],
            owner_user_id=_user_id(db, owner),
        )
        row = conn.execute(
            "SELECT id FROM quiz_question WHERE question = %s", (question,)
        ).fetchone()
    assert row is not None
    return int(row[0])


def _mark_state(db: ScratchDatabase, user_id: int, concept_id: int) -> str | None:
    with db.connect() as conn:
        mark = mark_of(conn, user_id, concept_id)
    return None if mark is None else mark[0]


def _quiz_jobs(db: ScratchDatabase) -> list[tuple[str, str]]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT kind, payload FROM jobs WHERE kind LIKE 'quiz.%' ORDER BY id"
        ).fetchall()
    return [(str(r[0]), str(r[1])) for r in rows]


def test_source_on_allowlist_enqueues_fetch(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    resp = client.post("/quiz/sources", json={"url": ALLOWED_URL}, headers=a)
    assert resp.status_code == 202
    assert isinstance(resp.json()["id"], int)
    assert _quiz_jobs(db) == [("quiz.fetch", json.dumps({"url": ALLOWED_URL}))]


def test_source_off_allowlist_is_400_and_enqueues_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    resp = client.post("/quiz/sources", json={"url": "https://evil.test/page"}, headers=a)
    assert resp.status_code == 400
    assert _quiz_jobs(db) == []


def test_trusted_host_on_plain_http_is_400_not_the_cap(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    _trust(db, "ana", "example.org")
    resp = client.post("/quiz/sources", json={"url": "http://example.org/x"}, headers=a)
    assert resp.status_code == 400
    assert resp.json()["detail"] == "source is not on the allowlist"
    assert _quiz_jobs(db) == []


def test_new_host_at_the_pending_cap_is_400_with_the_cap_detail(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    user_id = _user_id(db, "ana")
    with db.connect() as conn:
        for index in range(MAX_PENDING_SOURCES):
            request_pending(conn, user_id, f"host{index}.example.test")
        conn.commit()
    resp = client.post(
        "/quiz/sources", json={"url": "https://one-too-many.example.test/x"}, headers=a
    )
    assert resp.status_code == 400
    assert resp.json()["detail"] == (
        "too many pending sources: the owner must trust or remove one first"
    )
    assert _quiz_jobs(db) == []


def test_source_request_needs_bearer(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    resp = client.post("/quiz/sources", json={"url": ALLOWED_URL})
    assert resp.status_code == 401


def _client_for_class(db: ScratchDatabase, cfg: Config, quiz_class: str) -> TestClient:
    """A test client whose config copy sets the quiz generate task class to `quiz_class`."""
    sections = {section: dict(values) for section, values in cfg.sections.items()}
    sections["model_chains"]["quiz_generate"] = (
        ["low"] if quiz_class == "cloud-only" else ["kata-l"]
    )
    app = create_app(Config(sections=sections))

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    return TestClient(app)


def test_source_cloud_only_without_token_still_queues_fetch(
    db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = _client_for_class(db, cfg, "cloud-only")
    a = _token_for(client, db, cfg, "ana")
    resp = client.post("/quiz/sources", json={"url": ALLOWED_URL}, headers=a)
    assert resp.status_code == 202
    assert [kind for kind, _ in _quiz_jobs(db)] == ["quiz.fetch"]


def test_source_local_class_without_token_is_202(
    db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = _client_for_class(db, cfg, "kata-l")
    a = _token_for(client, db, cfg, "ana")
    resp = client.post("/quiz/sources", json={"url": ALLOWED_URL}, headers=a)
    assert resp.status_code == 202
    assert [kind for kind, _ in _quiz_jobs(db)] == ["quiz.fetch"]


def test_mini_quiz_has_links_and_no_answer_index(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    _seed_defaults(db, "ana")
    _seed_question(db)
    resp = client.get("/quiz/mini", headers=a)
    assert resp.status_code == 200
    items = resp.json()
    assert len(items) == 1
    item = items[0]
    assert item["question"] == "Which call parses JSON?"
    assert item["choices"] == ["dump", "loads", "parse", "read"]
    assert item["source_url"] == ALLOWED_URL
    assert item["tier"] == 1
    assert item["licence"] == LICENCE
    assert "answer_index" not in item


def test_revoked_host_questions_leave_the_mini_quiz(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    _seed_question(db)
    sources = client.get("/quiz/sources", headers=a).json()
    docs_id = next(item["id"] for item in sources if item["host"] == "docs.python.org")
    assert len(client.get("/quiz/mini", headers=a).json()) == 1
    resp = client.post(f"/quiz/sources/{docs_id}/revoke", headers=a)
    assert resp.status_code == 204
    assert client.get("/quiz/mini", headers=a).json() == []


def test_tier_2_host_only_its_truster_is_served(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    b = _token_for(client, db, cfg, "bob")
    _seed_defaults(db, "ana")
    _seed_defaults(db, "bob")
    _trust(db, "ana", "example.org")
    with db.connect() as conn:
        source_id = put_source(conn, TIER_2_URL, 2, LICENCE, None, "c" * 64)
        put_questions(
            conn,
            source_id,
            [{"question": "Tier two?", "choices": ["x", "y"], "answer_index": 0, "quote": "q"}],
            owner_user_id=_user_id(db, "ana"),
        )
    assert [item["question"] for item in client.get("/quiz/mini", headers=a).json()] == [
        "Tier two?"
    ]
    assert client.get("/quiz/mini", headers=b).json() == []


def test_mini_quiz_caps_at_five(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    a = _token_for(client, db, cfg, "ana")
    _seed_defaults(db, "ana")
    with db.connect() as conn:
        source_id = put_source(conn, ALLOWED_URL, 1, LICENCE, None, "b" * 64)
        put_questions(
            conn,
            source_id,
            [
                {"question": f"q{i}?", "choices": ["x", "y"], "answer_index": 0, "quote": "q"}
                for i in range(8)
            ],
            owner_user_id=_user_id(db, "ana"),
        )
    resp = client.get("/quiz/mini", headers=a)
    assert resp.status_code == 200
    assert len(resp.json()) == 5


def test_correct_answer_moves_new_to_learning_only(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db, answer_index=1)
    concept = _concept(client, a, _topic(client, a), "json")
    resp = client.post(
        "/quiz/answer", json={"question_id": qid, "choice": 1, "concept_id": concept}, headers=a
    )
    assert resp.status_code == 200
    assert resp.json()["correct"] is True
    assert resp.json()["state"] == "learning"
    assert _mark_state(db, _user_id(db, "ana"), concept) == "learning"


def test_correct_answer_never_sets_known_or_lowers_learning(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db, answer_index=1)
    concept = _concept(client, a, _topic(client, a), "json")
    uid = _user_id(db, "ana")
    with db.connect() as conn:
        set_concept_mark(conn, uid, concept, "known")
    resp = client.post(
        "/quiz/answer", json={"question_id": qid, "choice": 1, "concept_id": concept}, headers=a
    )
    assert resp.json()["correct"] is True
    assert resp.json()["state"] == "known"
    assert _mark_state(db, uid, concept) == "known"


def test_wrong_answer_changes_nothing(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db, answer_index=1)
    concept = _concept(client, a, _topic(client, a), "json")
    uid = _user_id(db, "ana")
    resp = client.post(
        "/quiz/answer", json={"question_id": qid, "choice": 0, "concept_id": concept}, headers=a
    )
    assert resp.status_code == 200
    assert resp.json()["correct"] is False
    assert resp.json()["state"] == "new"
    assert _mark_state(db, uid, concept) is None


def test_answer_unknown_question_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    concept = _concept(client, a, _topic(client, a), "json")
    resp = client.post(
        "/quiz/answer", json={"question_id": 999999, "choice": 0, "concept_id": concept}, headers=a
    )
    assert resp.status_code == 404


def test_answer_choice_out_of_range_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db)
    concept = _concept(client, a, _topic(client, a), "json")
    resp = client.post(
        "/quiz/answer", json={"question_id": qid, "choice": 9, "concept_id": concept}, headers=a
    )
    assert resp.status_code == 422


def test_answer_concept_of_another_user_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    b = _token_for(client, db, cfg, "ben")
    qid = _seed_question(db, answer_index=1)
    concept_of_ana = _concept(client, a, _topic(client, a), "json")
    resp = client.post(
        "/quiz/answer",
        json={"question_id": qid, "choice": 1, "concept_id": concept_of_ana},
        headers=b,
    )
    assert resp.status_code == 404
    assert _mark_state(db, _user_id(db, "ana"), concept_of_ana) is None


def test_answer_body_cannot_carry_answer_index(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db, answer_index=1)
    concept = _concept(client, a, _topic(client, a), "json")
    body: dict[str, Any] = {
        "question_id": qid,
        "choice": 0,
        "concept_id": concept,
        "answer_index": 0,
    }
    resp = client.post("/quiz/answer", json=body, headers=a)
    assert resp.status_code == 200
    assert resp.json()["correct"] is False


RE_URL = "https://docs.python.org/3/library/re.html"


def _item(text: str) -> dict[str, Any]:
    return {"question": text, "choices": ["x", "y"], "answer_index": 0, "quote": "q"}


def test_other_users_and_ownerless_questions_are_never_served(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    _token_for(client, db, cfg, "bob")
    _seed_defaults(db, "ana")
    _seed_defaults(db, "bob")
    bobs_qid = _seed_question(db, owner="bob")
    with db.connect() as conn:
        source_id = put_source(conn, ALLOWED_URL, 1, LICENCE, None, "d" * 64)
        row = conn.execute(
            "INSERT INTO quiz_question (source_id, owner_user_id, question, choices, answer_index, "
            "quote) VALUES (%s, NULL, %s, %s, %s, %s) RETURNING id",
            (source_id, "Old question?", Jsonb(["x", "y"]), 0, "q"),
        ).fetchone()
    assert row is not None
    ownerless_qid = int(row[0])
    assert client.get("/quiz/mini", headers=a).json() == []
    concept = _concept(client, a, _topic(client, a), "json")
    for qid in (bobs_qid, ownerless_qid):
        resp = client.post(
            "/quiz/answer", json={"question_id": qid, "choice": 0, "concept_id": concept}, headers=a
        )
        assert resp.status_code == 404


def test_mini_quiz_items_show_no_answer_index_quote_or_concept(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    _seed_defaults(db, "ana")
    _seed_question(db)
    item = client.get("/quiz/mini", headers=a).json()[0]
    assert set(item) == {"id", "question", "choices", "source_url", "tier", "licence"}


def test_mini_quiz_page_url_serves_only_that_page(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    _seed_defaults(db, "ana")
    with db.connect() as conn:
        uid = _user_id(db, "ana")
        json_source = put_source(conn, ALLOWED_URL, 1, LICENCE, None, "e" * 64)
        put_questions(conn, json_source, [_item("On json page?")], owner_user_id=uid)
        re_source = put_source(conn, RE_URL, 1, LICENCE, None, "f" * 64)
        put_questions(conn, re_source, [_item("On re page?")], owner_user_id=uid)
    resp = client.get(
        "/quiz/mini",
        params={"page_url": "HTTPS://docs.python.org/3/library/json.html#top"},
        headers=a,
    )
    assert resp.status_code == 200
    assert [item["question"] for item in resp.json()] == ["On json page?"]
    other = client.get(
        "/quiz/mini", params={"page_url": "https://docs.python.org/3/library/zip.html"}, headers=a
    )
    assert other.json() == []


def test_mini_quiz_track_id_serves_only_track_pages(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    _seed_defaults(db, "ana")
    with db.connect() as conn:
        uid = _user_id(db, "ana")
        track_id = create_track(conn, uid, "Json", date(2027, 1, 31), 0, []).id
        goal = create_goal(conn, uid, track_id, "Parsing", None)
        assert goal is not None
        add_source(conn, uid, goal.id, "page", ALLOWED_URL, "body")
        json_source = put_source(conn, ALLOWED_URL, 1, LICENCE, None, "e" * 64)
        put_questions(conn, json_source, [_item("On track page?")], owner_user_id=uid)
        re_source = put_source(conn, RE_URL, 1, LICENCE, None, "f" * 64)
        put_questions(conn, re_source, [_item("Off track page?")], owner_user_id=uid)
        empty_track = create_track(conn, uid, "Empty", date(2027, 1, 31), 0, []).id
    resp = client.get("/quiz/mini", params={"track_id": track_id}, headers=a)
    assert resp.status_code == 200
    assert [item["question"] for item in resp.json()] == ["On track page?"]
    assert client.get("/quiz/mini", params={"track_id": empty_track}, headers=a).json() == []
    assert client.get("/quiz/mini", params={"track_id": 999999}, headers=a).status_code == 404


def test_mini_quiz_track_of_another_user_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    _token_for(client, db, cfg, "bob")
    with db.connect() as conn:
        bob_track = create_track(conn, _user_id(db, "bob"), "Bob", date(2027, 1, 31), 0, []).id
    resp = client.get("/quiz/mini", params={"track_id": bob_track}, headers=a)
    assert resp.status_code == 404


def test_mini_quiz_page_url_and_track_id_together_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    resp = client.get("/quiz/mini", params={"page_url": ALLOWED_URL, "track_id": 1}, headers=a)
    assert resp.status_code == 422


def test_mini_quiz_malformed_page_url_is_422_not_500(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    resp = client.get("/quiz/mini", params={"page_url": "http://["}, headers=a)
    assert resp.status_code == 422


def test_answer_shows_right_index_quote_and_concept(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db, answer_index=1)
    concept = _concept(client, a, _topic(client, a), "json")
    resp = client.post(
        "/quiz/answer", json={"question_id": qid, "choice": 0, "concept_id": concept}, headers=a
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["right_index"] == 1
    assert body["quote"] == "json.loads parses a string."
    assert body["concept"] == {"id": concept, "label": "json", "state": "new"}


def test_answer_without_concept_id_uses_the_tested_concept(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db, answer_index=1)
    concept = _concept(client, a, _topic(client, a), "json")
    resp = client.post("/quiz/answer", json={"question_id": qid, "choice": 1}, headers=a)
    assert resp.status_code == 200
    assert resp.json()["concept"]["id"] == concept
    assert resp.json()["state"] == "learning"
    assert _mark_state(db, _user_id(db, "ana"), concept) == "learning"


def test_answer_with_no_tested_concept_writes_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db, question="Which call parses text?", answer_index=1)
    concept = _concept(client, a, _topic(client, a), "xylophone")
    resp = client.post("/quiz/answer", json={"question_id": qid, "choice": 1}, headers=a)
    assert resp.status_code == 200
    assert resp.json()["concept"] is None
    assert resp.json()["state"] == "new"
    assert _mark_state(db, _user_id(db, "ana"), concept) is None


def test_wrong_answer_on_known_keeps_known_and_opens_a_question(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db, answer_index=1)
    concept = _concept(client, a, _topic(client, a), "json")
    uid = _user_id(db, "ana")
    with db.connect() as conn:
        set_concept_mark(conn, uid, concept, "known")
    resp = client.post(
        "/quiz/answer", json={"question_id": qid, "choice": 0, "concept_id": concept}, headers=a
    )
    assert resp.json()["correct"] is False
    assert resp.json()["state"] == "known"
    assert _mark_state(db, uid, concept) == "known"
    with db.connect() as conn:
        open_questions = conn.execute(
            "SELECT COUNT(*) FROM study_lower_questions WHERE user_id = %s AND concept_id = %s "
            "AND status = 'open'",
            (uid, concept),
        ).fetchone()
    assert open_questions == (1,)


def test_wrong_answer_leaves_learning_alone(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    qid = _seed_question(db, answer_index=1)
    concept = _concept(client, a, _topic(client, a), "json")
    uid = _user_id(db, "ana")
    with db.connect() as conn:
        set_concept_mark(conn, uid, concept, "learning")
    resp = client.post(
        "/quiz/answer", json={"question_id": qid, "choice": 0, "concept_id": concept}, headers=a
    )
    assert resp.json()["correct"] is False
    assert resp.json()["state"] == "learning"
    assert _mark_state(db, uid, concept) == "learning"
