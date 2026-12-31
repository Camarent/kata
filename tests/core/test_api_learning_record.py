"""API of the learning record: a concept's evidence, the open lower questions and their answer.

Each claim C1 to C4 of the task has a named test here. Runs against a real migrated Postgres.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.storage.concept_merges import record_merge, undo_merge
from kata_core.storage.concepts import create_concept
from kata_core.storage.learning_record import Evidence, record_evidence
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase


def _at(minute: int) -> datetime:
    return datetime(2026, 1, 1, 12, minute % 60, tzinfo=UTC)


def _owned_concept(db: ScratchDatabase, user_id: int, label: str) -> int:
    """A concept owned by `user_id` in a topic that user owns."""
    with db.connect() as conn:
        category = ensure_category(conn, "learning-record-api")
        topic = ensure_topic(conn, category, f"topic of {label}", owner_user_id=user_id)
        return create_concept(conn, topic, label, owner_user_id=user_id)


def _open_lower_question(db: ScratchDatabase, user_id: int, label: str) -> tuple[int, int]:
    """A Known concept of `user_id` with one failed answer that asks to lower it.

    Return (concept_id, open question id).
    """
    concept_id = _owned_concept(db, user_id, label)
    with db.connect() as conn:
        record_evidence(
            conn,
            user_id,
            concept_id,
            Evidence(
                kind="study_quiz", outcome="correct", state="known", confidence="built", at=_at(0)
            ),
        )
        attempt = conn.execute(
            "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, asked, answer, verdict, "
            "grader) VALUES (%s, %s, 'quiz', 'recall', 'What does TCP guarantee?', 'order only', "
            "'wrong', 'exact') RETURNING id",
            (user_id, concept_id),
        ).fetchone()
        assert attempt is not None
        recorded = record_evidence(
            conn,
            user_id,
            concept_id,
            Evidence(
                kind="study_quiz",
                outcome="wrong",
                asks_lower=True,
                attempt_id=int(attempt[0]),
                detail="reordering",
                at=_at(1),
            ),
        )
    assert recorded.question_id is not None
    return concept_id, recorded.question_id


def _question_status(db: ScratchDatabase, question_id: int) -> str:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT status FROM study_lower_questions WHERE id = %s", (question_id,)
        ).fetchone()
    assert row is not None
    return str(row[0])


def _concept_state(db: ScratchDatabase, user_id: int, concept_id: int) -> str | None:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT state FROM study_known WHERE user_id = %s AND concept_id = %s",
            (user_id, concept_id),
        ).fetchone()
    return None if row is None else str(row[0])


def _evidence_rows(db: ScratchDatabase, user_id: int, concept_id: int, count: int) -> None:
    """Add `count` evidence rows with no state change to the concept of `user_id`."""
    with db.connect() as conn:
        for minute in range(count):
            record_evidence(
                conn,
                user_id,
                concept_id,
                Evidence(kind="study_quiz", outcome="wrong", at=_at(minute + 2)),
            )


# C1: GET /v1/learning-record/concepts/{concept_id}


def test_concept_record_returns_state_and_evidence_of_own_concept(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    concept_id, _ = _open_lower_question(db, ana_id, "tcp ordering")
    resp = client.get(f"/v1/learning-record/concepts/{concept_id}", headers=ana)
    assert resp.status_code == 200
    body = resp.json()
    assert body["label"] == "tcp ordering"
    assert body["state"] == "known"
    assert [row["outcome"] for row in body["evidence"]] == ["wrong", "correct"]


def test_concept_record_default_limit_is_20_rows(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    concept_id = _owned_concept(db, ana_id, "dns")
    _evidence_rows(db, ana_id, concept_id, 25)
    resp = client.get(f"/v1/learning-record/concepts/{concept_id}", headers=ana)
    assert resp.status_code == 200
    assert len(resp.json()["evidence"]) == 20


def test_concept_record_limit_query_caps_the_rows(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    concept_id = _owned_concept(db, ana_id, "dns")
    _evidence_rows(db, ana_id, concept_id, 3)
    resp = client.get(f"/v1/learning-record/concepts/{concept_id}?limit=1", headers=ana)
    assert resp.status_code == 200
    assert len(resp.json()["evidence"]) == 1


@pytest.mark.parametrize("limit", [0, 101], ids=["below_min", "above_max"])
def test_concept_record_limit_outside_1_to_100_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Any, limit: int
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    concept_id = _owned_concept(db, ana_id, "dns")
    resp = client.get(f"/v1/learning-record/concepts/{concept_id}?limit={limit}", headers=ana)
    assert resp.status_code == 422


def test_concept_record_of_other_users_concept_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    _, ben = bearer_and_user(db, "ben")
    concept_id, _ = _open_lower_question(db, ana_id, "tcp ordering")
    resp = client.get(f"/v1/learning-record/concepts/{concept_id}", headers=ben)
    assert resp.status_code == 404


def test_concept_record_missing_concept_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    _, ana = bearer_and_user(db, "ana")
    resp = client.get("/v1/learning-record/concepts/999999", headers=ana)
    assert resp.status_code == 404


def test_concept_record_schema_declares_404(client: TestClient) -> None:
    schema = client.app.openapi()
    responses = schema["paths"]["/v1/learning-record/concepts/{concept_id}"]["get"]["responses"]
    assert "404" in responses


# C2: GET /v1/learning-record/questions


def test_open_questions_lists_own_question_with_failed_answer(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    concept_id, question_id = _open_lower_question(db, ana_id, "tcp ordering")
    resp = client.get("/v1/learning-record/questions", headers=ana)
    assert resp.status_code == 200
    rows = resp.json()
    assert [row["id"] for row in rows] == [question_id]
    assert rows[0]["concept_id"] == concept_id
    assert rows[0]["answer"] == "order only"
    assert rows[0]["asked"] == "What does TCP guarantee?"


def test_open_questions_hides_other_users_question(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    _, ben = bearer_and_user(db, "ben")
    _open_lower_question(db, ana_id, "tcp ordering")
    resp = client.get("/v1/learning-record/questions", headers=ben)
    assert resp.status_code == 200
    assert resp.json() == []


# C3: POST /v1/learning-record/questions/{question_id}/answer


def test_answer_lower_true_sets_concept_to_learning(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    concept_id, question_id = _open_lower_question(db, ana_id, "tcp ordering")
    resp = client.post(
        f"/v1/learning-record/questions/{question_id}/answer", json={"lower": True}, headers=ana
    )
    assert resp.status_code == 200
    assert resp.json() == {"concept_id": concept_id, "state": "learning"}
    assert _concept_state(db, ana_id, concept_id) == "learning"
    assert _question_status(db, question_id) != "open"


def test_answer_lower_false_keeps_concept_known(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    concept_id, question_id = _open_lower_question(db, ana_id, "tcp ordering")
    resp = client.post(
        f"/v1/learning-record/questions/{question_id}/answer", json={"lower": False}, headers=ana
    )
    assert resp.status_code == 200
    assert resp.json() == {"concept_id": concept_id, "state": "known"}
    assert _concept_state(db, ana_id, concept_id) == "known"


def test_answer_missing_question_is_404(client: TestClient, db: ScratchDatabase, cfg: Any) -> None:
    _, ana = bearer_and_user(db, "ana")
    resp = client.post(
        "/v1/learning-record/questions/999999/answer", json={"lower": True}, headers=ana
    )
    assert resp.status_code == 404


def test_answer_other_users_question_is_404_and_changes_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    _, ben = bearer_and_user(db, "ben")
    concept_id, question_id = _open_lower_question(db, ana_id, "tcp ordering")
    resp = client.post(
        f"/v1/learning-record/questions/{question_id}/answer", json={"lower": True}, headers=ben
    )
    assert resp.status_code == 404
    assert _question_status(db, question_id) == "open"
    assert _concept_state(db, ana_id, concept_id) == "known"


def test_answer_twice_is_409(client: TestClient, db: ScratchDatabase, cfg: Any) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    concept_id, question_id = _open_lower_question(db, ana_id, "tcp ordering")
    url = f"/v1/learning-record/questions/{question_id}/answer"
    assert client.post(url, json={"lower": True}, headers=ana).status_code == 200
    resp = client.post(url, json={"lower": False}, headers=ana)
    assert resp.status_code == 409
    assert _concept_state(db, ana_id, concept_id) == "learning"


def test_answer_after_undo_of_merge_is_409_not_500(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    with db.connect() as conn:
        topic = ensure_topic(
            conn, ensure_category(conn, "learning-record-api"), "merge topic", owner_user_id=ana_id
        )
        canonical = create_concept(conn, topic, "IP address", owner_user_id=ana_id)
        merged = create_concept(conn, topic, "IPv4 address", owner_user_id=ana_id)
        record_evidence(
            conn,
            ana_id,
            merged,
            Evidence(
                kind="study_quiz", outcome="correct", state="known", confidence="built", at=_at(0)
            ),
        )
        merge_id = record_merge(conn, ana_id, canonical, merged, 0.95)
        attempt = conn.execute(
            "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, asked, answer, verdict, "
            "grader) VALUES (%s, %s, 'quiz', 'recall', 'What does TCP guarantee?', 'order only', "
            "'wrong', 'exact') RETURNING id",
            (ana_id, canonical),
        ).fetchone()
        assert attempt is not None
        recorded = record_evidence(
            conn,
            ana_id,
            canonical,
            Evidence(
                kind="study_quiz",
                outcome="wrong",
                asks_lower=True,
                attempt_id=int(attempt[0]),
                at=_at(1),
            ),
        )
        assert recorded.question_id is not None
        undo_merge(conn, ana_id, merge_id)
    url = f"/v1/learning-record/questions/{recorded.question_id}/answer"
    resp = client.post(url, json={"lower": True}, headers=ana)
    assert resp.status_code == 409


@pytest.mark.parametrize("lower", [True, False], ids=["lower", "keep"])
def test_answer_for_concept_without_state_is_409_not_500(
    client: TestClient, db: ScratchDatabase, cfg: Any, lower: bool
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _, question_id = _open_lower_question(db, ana_id, "tcp ordering")
    with db.connect() as conn:
        conn.execute("DELETE FROM study_known WHERE user_id = %s", (ana_id,))
    url = f"/v1/learning-record/questions/{question_id}/answer"
    resp = client.post(url, json={"lower": lower}, headers=ana)
    assert resp.status_code == 409


@pytest.mark.parametrize(
    "body",
    [{}, {"lower": "yes"}, {"lower": None}],
    ids=["missing", "string", "null"],
)
def test_answer_without_a_boolean_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Any, body: dict[str, Any]
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _, question_id = _open_lower_question(db, ana_id, "tcp ordering")
    resp = client.post(
        f"/v1/learning-record/questions/{question_id}/answer", json=body, headers=ana
    )
    assert resp.status_code == 422
    assert _question_status(db, question_id) == "open"


# C4: every route needs a token; a user never sees or changes another user's rows


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/v1/learning-record/concepts/1"),
        ("GET", "/v1/learning-record/questions"),
        ("POST", "/v1/learning-record/questions/1/answer"),
    ],
    ids=["concept", "questions", "answer"],
)
def test_route_without_token_is_401(
    client: TestClient, db: ScratchDatabase, cfg: Any, method: str, path: str
) -> None:
    resp = client.request(method, path, json={"lower": True})
    assert resp.status_code == 401


def test_user_b_cannot_read_or_change_user_a_rows(
    client: TestClient, db: ScratchDatabase, cfg: Any
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    _, ben = bearer_and_user(db, "ben")
    concept_id, question_id = _open_lower_question(db, ana_id, "tcp ordering")
    assert client.get(f"/v1/learning-record/concepts/{concept_id}", headers=ben).status_code == 404
    listed = client.get("/v1/learning-record/questions", headers=ben).json()
    assert all(row["id"] != question_id for row in listed)
    answer = client.post(
        f"/v1/learning-record/questions/{question_id}/answer", json={"lower": True}, headers=ben
    )
    assert answer.status_code == 404
    assert _question_status(db, question_id) == "open"
