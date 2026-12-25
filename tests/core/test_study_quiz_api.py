"""Study quiz routes (task-13): planned items, one attempt per item, and user isolation."""

from __future__ import annotations

import json
from typing import Any

from fastapi.testclient import TestClient
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

QUIZZES = "/v1/study/quizzes"
DUE_PAST = "2000-01-01T00:00:00+00:00"
NOT_DUE_FUTURE = "2999-01-01T00:00:00+00:00"
LAST_SEEN = "2000-01-01T00:00:00+00:00"


def _concept(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_concepts (name, norm_name) VALUES (%s, %s) RETURNING id",
            (name, name.lower()),
        ).fetchone()
        assert row is not None
        return int(row[0])


def _point(db: ScratchDatabase, concept_id: int, key: str, owner: int | None = None) -> int:
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, "
            "identity_key, owner_user_id) VALUES (%s, %s, 'a', 'core', 'recall', %s, %s) "
            "RETURNING id",
            (concept_id, f"question {key}", key, owner),
        ).fetchone()
        assert row is not None
        return int(row[0])


def _state(db: ScratchDatabase, user_id: int, point_id: int, next_review: str) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO study_point_state (user_id, point_id, stability, difficulty, last_seen, "
            "next_review) VALUES (%s, %s, 2.0, 5.0, %s, %s)",
            (user_id, point_id, LAST_SEEN, next_review),
        )


def _source(db: ScratchDatabase, user_id: int, point_id: int) -> None:
    """Give the point a source page of the user: the user met it."""
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_sources (user_id, page_key, url) VALUES (%s, %s, 'https://example.org') "
            "RETURNING id",
            (user_id, f"page-{point_id}"),
        ).fetchone()
        assert row is not None
        conn.execute(
            "INSERT INTO kg_point_sources (point_id, source_id) VALUES (%s, %s)",
            (point_id, row[0]),
        )


def _report(db: ScratchDatabase, user_id: int, point_id: int) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO study_reports (user_id, entity, entity_id, status) "
            "VALUES (%s, 'point', %s, 'open')",
            (user_id, point_id),
        )


def _count(db: ScratchDatabase, sql: str, params: tuple[Any, ...]) -> int:
    with db.connect() as conn:
        row = conn.execute(sql, params).fetchone()
        assert row is not None
        return int(row[0])


def _seed_points(db: ScratchDatabase, user_id: int, other_id: int) -> dict[str, int]:
    """One new, one due, one not-due, one reported, one private to the other user, one more new."""
    concept = _concept(db, "Cell")
    points = {
        "new": _point(db, concept, "k-new"),
        "due": _point(db, concept, "k-due"),
        "future": _point(db, concept, "k-future"),
        "reported": _point(db, concept, "k-reported"),
        "private": _point(db, concept, "k-private", owner=other_id),
    }
    for key in ("new", "due", "future", "reported"):
        _source(db, user_id, points[key])
    _state(db, user_id, points["due"], DUE_PAST)
    _state(db, user_id, points["future"], NOT_DUE_FUTURE)
    _report(db, user_id, points["reported"])
    return points


def _create(client: TestClient, headers: dict[str, str]) -> dict[str, Any]:
    response = client.post(QUIZZES, headers=headers)
    assert response.status_code == 201
    body: dict[str, Any] = response.json()
    return body


def _item_for(quiz: dict[str, Any], point_id: int) -> int:
    matches = [item["pos"] for item in quiz["items"] if item["point_id"] == point_id]
    assert len(matches) == 1
    pos: int = matches[0]
    return pos


def test_quiz_holds_only_due_or_new_points(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    points = _seed_points(db, user_a, user_b)
    quiz = _create(client, headers_a)
    held = {item["point_id"] for item in quiz["items"]}
    assert held == {points["new"], points["due"]}
    assert points["future"] not in held
    assert points["reported"] not in held
    assert points["private"] not in held


def test_own_private_point_is_held(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    concept = _concept(db, "Cell")
    own = _point(db, concept, "k-own", owner=user_a)
    quiz = _create(client, headers_a)
    assert own in {item["point_id"] for item in quiz["items"]}


def test_public_point_from_own_source_is_held(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    concept = _concept(db, "Cell")
    point = _point(db, concept, "k-sourced")
    _source(db, user_a, point)
    quiz = _create(client, headers_a)
    assert point in {item["point_id"] for item in quiz["items"]}


def test_public_point_with_own_state_is_held(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    concept = _concept(db, "Cell")
    point = _point(db, concept, "k-stated")
    _state(db, user_a, point, DUE_PAST)
    quiz = _create(client, headers_a)
    assert point in {item["point_id"] for item in quiz["items"]}


def test_public_point_from_other_users_page_is_not_held(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    concept = _concept(db, "Cell")
    point = _point(db, concept, "k-theirs")
    _source(db, user_b, point)
    quiz = _create(client, headers_a)
    assert point not in {item["point_id"] for item in quiz["items"]}


def test_person_who_met_nothing_gets_an_empty_quiz(client: TestClient, db: ScratchDatabase) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    concept = _concept(db, "Cell")
    _point(db, concept, "k-unmet")
    quiz = _create(client, headers_a)
    assert quiz["items"] == []


def test_answer_writes_one_attempt_and_links_it(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    points = _seed_points(db, user_a, user_b)
    quiz = _create(client, headers_a)
    pos = _item_for(quiz, points["new"])
    response = client.post(
        f"{QUIZZES}/{quiz['id']}/items/{pos}/answer", json={"answer": "a"}, headers=headers_a
    )
    assert response.status_code == 200
    answered = response.json()
    assert answered["status"] == "graded"
    assert answered["verdict"] == "correct"
    assert answered["attempt_id"] is not None
    linked = _count(
        db,
        "SELECT count(*) FROM study_quiz_items WHERE quiz_id = %s AND pos = %s AND attempt_id = %s",
        (quiz["id"], pos, answered["attempt_id"]),
    )
    assert linked == 1
    attempts = _count(db, "SELECT count(*) FROM study_attempts WHERE user_id = %s", (user_a,))
    assert attempts == 1


def test_item_cannot_be_answered_twice(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    points = _seed_points(db, user_a, user_b)
    quiz = _create(client, headers_a)
    pos = _item_for(quiz, points["new"])
    url = f"{QUIZZES}/{quiz['id']}/items/{pos}/answer"
    first = client.post(url, json={"answer": "a"}, headers=headers_a)
    assert first.status_code == 200
    second = client.post(url, json={"answer": "a"}, headers=headers_a)
    assert second.status_code == 200
    assert second.json()["attempt_id"] == first.json()["attempt_id"]
    assert client.post(url, json={"answer": "b"}, headers=headers_a).status_code == 409
    attempts = _count(db, "SELECT count(*) FROM study_attempts WHERE user_id = %s", (user_a,))
    assert attempts == 1


def test_user_b_cannot_read_or_answer_user_a_quiz(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, headers_b = bearer_and_user(db, "bob")
    points = _seed_points(db, user_a, user_b)
    quiz = _create(client, headers_a)
    pos = _item_for(quiz, points["new"])
    assert client.get(f"{QUIZZES}/{quiz['id']}", headers=headers_b).status_code == 404
    answer = client.post(
        f"{QUIZZES}/{quiz['id']}/items/{pos}/answer", json={"answer": "a"}, headers=headers_b
    )
    assert answer.status_code == 404
    attempts = _count(db, "SELECT count(*) FROM study_attempts", ())
    assert attempts == 0
    assert client.get(f"{QUIZZES}/{quiz['id']}", headers=headers_a).status_code == 200


def test_model_answer_cannot_be_answered_again(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    points = _seed_points(db, user_a, user_b)
    quiz = _create(client, headers_a)
    pos = _item_for(quiz, points["new"])
    url = f"{QUIZZES}/{quiz['id']}/items/{pos}/answer"
    first = client.post(url, json={"answer": "wrong"}, headers=headers_a)
    assert first.status_code == 200
    assert first.json()["status"] == "pending"
    second = client.post(url, json={"answer": "wrong"}, headers=headers_a)
    assert second.status_code == 200
    assert second.json()["status"] == "pending"
    assert second.json()["ask_id"] == first.json()["ask_id"]
    assert client.post(url, json={"answer": "other"}, headers=headers_a).status_code == 409
    asks = _count(
        db,
        "SELECT count(*) FROM jobs WHERE user_id = %s AND kind = 'study.ask'",
        (user_a,),
    )
    assert asks == 1


def test_failed_grade_ask_lets_the_item_be_answered_again(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    points = _seed_points(db, user_a, user_b)
    quiz = _create(client, headers_a)
    pos = _item_for(quiz, points["new"])
    url = f"{QUIZZES}/{quiz['id']}/items/{pos}/answer"
    first = client.post(url, json={"answer": "wrong"}, headers=headers_a)
    assert first.status_code == 200
    with db.connect() as conn:
        conn.execute("UPDATE jobs SET status = 'failed' WHERE user_id = %s", (user_a,))
    again = client.post(url, json={"answer": "wrong"}, headers=headers_a)
    assert again.status_code == 200
    assert again.json()["status"] == "pending"
    assert again.json()["ask_id"] != first.json()["ask_id"]


def test_done_grade_ask_without_a_grade_line_lets_the_item_be_answered_again(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    points = _seed_points(db, user_a, user_b)
    quiz = _create(client, headers_a)
    pos = _item_for(quiz, points["new"])
    url = f"{QUIZZES}/{quiz['id']}/items/{pos}/answer"
    first = client.post(url, json={"answer": "wrong"}, headers=headers_a)
    assert first.status_code == 200
    with db.connect() as conn:
        conn.execute(
            "UPDATE jobs SET status = 'done', output = %s WHERE user_id = %s",
            (json.dumps({"raw": "no grade line here\n"}), user_a),
        )
    again = client.post(url, json={"answer": "wrong"}, headers=headers_a)
    assert again.status_code == 200
    assert again.json()["status"] == "pending"
    assert again.json()["ask_id"] != first.json()["ask_id"]
    asks = _count(
        db,
        "SELECT count(*) FROM jobs WHERE user_id = %s AND kind = 'study.ask'",
        (user_a,),
    )
    assert asks == 2


def test_other_users_report_does_not_hide_point(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    points = _seed_points(db, user_a, user_b)
    _report(db, user_b, points["new"])
    quiz = _create(client, headers_a)
    assert points["new"] in {item["point_id"] for item in quiz["items"]}
