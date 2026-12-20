"""Study daily routes (task-6): the day's items with the cold test, one answer per item, user isolation."""

from __future__ import annotations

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
        _due(db, user_id, point_id)
    points["cold"] = _point(db, known_concept, "cold-core")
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
    assert _answer(client, headers_a, points["due-2"], "a").status_code == 200
    assert _answer(client, headers_a, points["due-2"], "a").status_code == 409


def test_pending_model_answer_cannot_be_answered_twice(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    points = _seed(db, user_a)
    _get(client, headers_a)
    first = _answer(client, headers_a, points["due-1"], "wrong words")
    assert first.status_code == 200
    assert first.json()["status"] == "pending"
    assert _answer(client, headers_a, points["due-1"], "wrong words").status_code == 409
    queued = _count(
        db,
        "SELECT count(*) FROM jobs WHERE user_id = %s AND kind = 'study.ask'",
        (user_a,),
    )
    assert queued == 1


def test_user_b_cannot_answer_user_a_item(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    points = _seed(db, user_a)
    _get(client, headers_a)
    assert _answer(client, headers_b, points["due-3"], "a").status_code == 404
