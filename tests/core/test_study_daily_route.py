"""Study daily routes (task-6): the day's items with the cold test, one answer per item, user isolation."""

from __future__ import annotations

import json
from typing import Any

from fastapi.testclient import TestClient
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

from kata_core.study.known import COLD_TEST_REASON, DEFAULT_CONFIDENCE, set_known

DAILY = "/v1/study/daily"
DUE_PAST = "2000-01-01T00:00:00+00:00"
LAST_SEEN = "2000-01-01T00:00:00+00:00"
KNOWN = "known"
DUE_KEYS = ("due-1", "due-2", "due-3")


def _concept(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_concepts (name, norm_name) VALUES (%s, %s) RETURNING id",
            (name, name.lower()),
        ).fetchone()
        assert row is not None
        return int(row[0])


def _point(db: ScratchDatabase, concept_id: int, key: str, priority: str = "core") -> int:
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, "
            "identity_key, owner_user_id) VALUES (%s, %s, 'a', %s, 'recall', %s, NULL) "
            "RETURNING id",
            (concept_id, f"question {key}", priority, key),
        ).fetchone()
        assert row is not None
        return int(row[0])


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


def _due(db: ScratchDatabase, user_id: int, point_id: int) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO study_point_state (user_id, point_id, stability, difficulty, last_seen, "
            "next_review) VALUES (%s, %s, 2.0, 5.0, %s, %s)",
            (user_id, point_id, LAST_SEEN, DUE_PAST),
        )


def _known(db: ScratchDatabase, user_id: int, concept_id: int) -> None:
    with db.connect() as conn:
        set_known(conn, user_id, concept_id, KNOWN, DEFAULT_CONFIDENCE, None, "test")


def _seed(db: ScratchDatabase, user_id: int) -> dict[str, int]:
    """Three due review points on one concept, and one core point of a known concept (the cold one)."""
    due_concept = _concept(db, "Cells")
    known_concept = _concept(db, "Atoms")
    points = {key: _point(db, due_concept, key) for key in DUE_KEYS}
    for point_id in points.values():
        _source(db, user_id, point_id)
        _due(db, user_id, point_id)
    points["cold"] = _point(db, known_concept, "cold-core")
    _source(db, user_id, points["cold"])
    _known(db, user_id, known_concept)
    return points


def _get(client: TestClient, headers: dict[str, str]) -> list[dict[str, Any]]:
    response = client.get(DAILY, headers=headers)
    assert response.status_code == 200
    items: list[dict[str, Any]] = response.json()["items"]
    return items


def _answer(client: TestClient, headers: dict[str, str], point_id: int, answer: str) -> Any:
    return client.post(f"{DAILY}/items/{point_id}/answer", json={"answer": answer}, headers=headers)


def _count(db: ScratchDatabase, sql: str, params: tuple[Any, ...]) -> int:
    with db.connect() as conn:
        row = conn.execute(sql, params).fetchone()
        assert row is not None
        return int(row[0])


def test_day_holds_the_due_points_and_the_cold_point(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    points = _seed(db, user_a)
    items = _get(client, headers_a)
    by_point = {item["point_id"]: item for item in items}
    assert set(by_point) == {points[key] for key in DUE_KEYS} | {points["cold"]}
    assert sum(1 for item in items if item["kind"] == "review") == 3
    cold = by_point[points["cold"]]
    assert cold["kind"] == "cold"
    assert set(cold) == set(by_point[points["due-1"]])
    assert items[-1]["point_id"] == points["cold"]


def test_point_from_other_users_page_is_not_a_daily_item(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    point = _point(db, _concept(db, "Cells"), "theirs")
    _source(db, user_b, point)
    assert _get(client, headers_a) == []


def test_person_who_met_nothing_gets_an_empty_day(client: TestClient, db: ScratchDatabase) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    _point(db, _concept(db, "Cells"), "unmet")
    assert _get(client, headers_a) == []


def test_cold_test_on_concept_without_met_point_adds_no_cold_item(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    known_concept = _concept(db, "Atoms")
    _point(db, known_concept, "cold-unmet")
    _known(db, user_a, known_concept)
    items = _get(client, headers_a)
    assert [item for item in items if item["kind"] == "cold"] == []


def test_answer_writes_one_daily_attempt(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    points = _seed(db, user_a)
    _get(client, headers_a)
    response = _answer(client, headers_a, points["due-1"], "a")
    assert response.status_code == 200
    assert response.json()["verdict"] == "correct"
    assert response.json()["attempt_id"] is not None
    attempts = _count(
        db,
        "SELECT count(*) FROM study_attempts WHERE user_id = %s AND point_id = %s AND mode = 'daily'",
        (user_a, points["due-1"]),
    )
    assert attempts == 1


def test_cold_fail_lowers_known_with_history(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    points = _seed(db, user_a)
    _get(client, headers_a)
    response = _answer(client, headers_a, points["cold"], "wrong words")
    assert response.status_code == 200
    assert response.json()["verdict"] == "wrong"
    state = _count(
        db,
        "SELECT count(*) FROM study_known WHERE user_id = %s AND state = 'learning'",
        (user_a,),
    )
    assert state == 1
    history = _count(
        db,
        "SELECT count(*) FROM study_known_history WHERE user_id = %s AND reason = %s",
        (user_a, COLD_TEST_REASON),
    )
    assert history == 1


def test_answered_item_cannot_be_answered_twice(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    points = _seed(db, user_a)
    _get(client, headers_a)
    first = _answer(client, headers_a, points["due-2"], "a")
    assert first.status_code == 200
    second = _answer(client, headers_a, points["due-2"], "a")
    assert second.status_code == 200
    assert second.json()["attempt_id"] == first.json()["attempt_id"]
    assert _answer(client, headers_a, points["due-2"], "b").status_code == 409


def test_pending_model_answer_resent_returns_the_same_ask(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    points = _seed(db, user_a)
    _get(client, headers_a)
    first = _answer(client, headers_a, points["due-1"], "wrong words")
    assert first.status_code == 200
    assert first.json()["status"] == "pending"
    second = _answer(client, headers_a, points["due-1"], "wrong words")
    assert second.status_code == 200
    assert second.json()["ask_id"] == first.json()["ask_id"]
    assert _answer(client, headers_a, points["due-1"], "other words").status_code == 409
    queued = _count(
        db,
        "SELECT count(*) FROM jobs WHERE user_id = %s AND kind = 'study.ask'",
        (user_a,),
    )
    assert queued == 1


def test_resent_cold_answer_returns_the_recorded_attempt(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    points = _seed(db, user_a)
    _get(client, headers_a)
    first = _answer(client, headers_a, points["cold"], "wrong words")
    assert first.status_code == 200
    second = _answer(client, headers_a, points["cold"], "wrong words")
    assert second.status_code == 200
    assert second.json()["attempt_id"] == first.json()["attempt_id"]
    stored = _count(
        db,
        "SELECT count(*) FROM study_attempts WHERE user_id = %s AND mode = 'cold_test' AND answer = %s",
        (user_a, "wrong words"),
    )
    assert stored == 1


def test_failed_grade_ask_lets_the_daily_item_be_answered_again(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    points = _seed(db, user_a)
    _get(client, headers_a)
    first = _answer(client, headers_a, points["due-1"], "wrong words")
    assert first.json()["status"] == "pending"
    with db.connect() as conn:
        conn.execute("UPDATE jobs SET status = 'failed' WHERE user_id = %s", (user_a,))
    again = _answer(client, headers_a, points["due-1"], "wrong words")
    assert again.status_code == 200
    assert again.json()["ask_id"] != first.json()["ask_id"]


def test_done_grade_ask_without_a_grade_line_lets_the_daily_item_be_answered_again(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    points = _seed(db, user_a)
    _get(client, headers_a)
    first = _answer(client, headers_a, points["due-1"], "wrong words")
    assert first.json()["status"] == "pending"
    with db.connect() as conn:
        conn.execute(
            "UPDATE jobs SET status = 'done', output = %s WHERE user_id = %s",
            (json.dumps({"raw": "no grade line here\n"}), user_a),
        )
    again = _answer(client, headers_a, points["due-1"], "wrong words")
    assert again.status_code == 200
    assert again.json()["ask_id"] != first.json()["ask_id"]


def test_user_b_cannot_answer_user_a_item(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    points = _seed(db, user_a)
    _get(client, headers_a)
    assert _answer(client, headers_b, points["due-3"], "a").status_code == 404


def _private_point(db: ScratchDatabase, owner_id: int, concept_id: int, key: str) -> int:
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, quote, priority, qtype, "
            "identity_key, owner_user_id) VALUES (%s, %s, 'secret answer', 'secret quote', 'core', "
            "'recall', %s, %s) RETURNING id",
            (concept_id, f"question {key}", key, owner_id),
        ).fetchone()
        assert row is not None
        return int(row[0])


def _attempt_body(point_id: int) -> dict[str, Any]:
    return {
        "mode": "quiz",
        "qtype": "recall",
        "verdict": "correct",
        "grader": "exact",
        "point_id": point_id,
    }


def test_daily_answer_on_another_users_private_point_is_404_without_quote(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    private = _private_point(db, user_b, _concept(db, "Secrets"), "b-private")
    response = _answer(client, headers_a, private, "a guess")
    assert response.status_code == 404
    assert "secret" not in response.text


def test_attempt_on_another_users_private_point_is_422(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    private = _private_point(db, user_b, _concept(db, "Secrets"), "b-private-attempt")
    response = client.post("/v1/study/attempts", json=_attempt_body(private), headers=headers_a)
    assert response.status_code == 422


def test_attempt_on_own_private_point_is_201(client: TestClient, db: ScratchDatabase) -> None:
    user_b, headers_b = bearer_and_user(db, "bob")
    private = _private_point(db, user_b, _concept(db, "Own"), "b-own-attempt")
    response = client.post("/v1/study/attempts", json=_attempt_body(private), headers=headers_b)
    assert response.status_code == 201
