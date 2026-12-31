"""Study routes (task-9): attempts, profile, known and ask poll, with user isolation and clamping."""

from __future__ import annotations

import json
from typing import Any

from fastapi.testclient import TestClient
from kata_core.storage.lower_questions import open_questions
from kata_core.study.asks import GRADE, REWRITE, STUDY_QUICK, queue_ask
from kata_core.study.profile import DEFAULT_PROFILE
from support.concepts import seed_concept
from support.learning import seed_known
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

STUDY_PREFIX = "/v1/study"
POINT_QUOTE = "A cell is the smallest unit of life."


def _seed_point(db: ScratchDatabase, user_id: int) -> dict[str, int]:
    """Seed one concept for `user_id` and one point on it; return their ids."""
    with db.connect() as conn:
        concept_id = seed_concept(conn, "Cell", user_id)
        point = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
            "VALUES (%s, 'q1', 'a', 'core', 'recall', 'k1') RETURNING id",
            (concept_id,),
        ).fetchone()
        assert point is not None
        return {"concept": concept_id, "point": int(point[0])}


def _attempt_body(ids: dict[str, int], **extra: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "mode": "quiz",
        "qtype": "recall",
        "verdict": "correct",
        "grader": "exact",
        "point_id": ids["point"],
    }
    body.update(extra)
    return body


def test_attempts_have_only_post_and_get(client: TestClient) -> None:
    paths = client.app.openapi()["paths"]
    assert set(paths[f"{STUDY_PREFIX}/attempts"]) == {"get", "post"}
    attempt_paths = [path for path in paths if path.startswith(f"{STUDY_PREFIX}/attempts")]
    methods = {method for path in attempt_paths for method in paths[path]}
    assert methods.isdisjoint({"put", "patch", "delete"})


def test_post_then_list_own_attempt(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers = bearer_and_user(db, "alice")
    ids = _seed_point(db, user_a)
    created = client.post(f"{STUDY_PREFIX}/attempts", json=_attempt_body(ids), headers=headers)
    assert created.status_code == 201
    listed = client.get(f"{STUDY_PREFIX}/attempts", headers=headers)
    assert listed.status_code == 200
    rows = listed.json()
    assert [row["id"] for row in rows] == [created.json()["id"]]
    assert rows[0]["verdict"] == "correct"
    assert rows[0]["point_id"] == ids["point"]


def test_attempt_body_user_id_is_ignored_and_b_sees_none_of_a(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, headers_b = bearer_and_user(db, "bob")
    ids = _seed_point(db, user_a)
    body = _attempt_body(ids, user_id=user_b)
    assert client.post(f"{STUDY_PREFIX}/attempts", json=body, headers=headers_a).status_code == 201
    assert client.get(f"{STUDY_PREFIX}/attempts", headers=headers_a).json() != []
    assert client.get(f"{STUDY_PREFIX}/attempts", headers=headers_b).json() == []
    assert user_a != user_b


def test_attempt_rejects_unknown_point(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    response = client.post(
        f"{STUDY_PREFIX}/attempts", json=_attempt_body({"point": 999999}), headers=headers
    )
    assert response.status_code == 422


def test_profile_defaults_then_put_clamps(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    default = client.get(f"{STUDY_PREFIX}/profile", headers=headers)
    assert default.status_code == 200
    assert default.json()["target_retention"] == DEFAULT_PROFILE.target_retention
    put = client.put(
        f"{STUDY_PREFIX}/profile",
        json={
            "daily_cap": 30,
            "daily_minutes": 15,
            "seconds_per_item": 25,
            "interval_bias": 3.0,
            "target_retention": 0.95,
            "notify": True,
        },
        headers=headers,
    )
    assert put.status_code == 200
    stored = put.json()
    assert stored["target_retention"] == 0.85
    assert stored["interval_bias"] == 1.5
    assert stored["daily_cap"] == 30
    assert stored["notify"] is True
    assert client.get(f"{STUDY_PREFIX}/profile", headers=headers).json() == stored


def test_profile_put_clamps_low_values_up(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    put = client.put(
        f"{STUDY_PREFIX}/profile",
        json={
            "daily_cap": 10,
            "daily_minutes": 5,
            "seconds_per_item": 20,
            "interval_bias": 0.1,
            "target_retention": 0.2,
        },
        headers=headers,
    )
    assert put.status_code == 200
    assert put.json()["target_retention"] == 0.70
    assert put.json()["interval_bias"] == 0.5


def test_profile_put_rejects_non_positive_minutes(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    put = client.put(
        f"{STUDY_PREFIX}/profile",
        json={
            "daily_cap": 0,
            "daily_minutes": 5,
            "seconds_per_item": 20,
            "interval_bias": 1.0,
            "target_retention": 0.8,
        },
        headers=headers,
    )
    assert put.status_code == 422


def test_profile_put_rejects_nan_target_retention(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    # json.dumps writes NaN as a bare token; FastAPI's json.loads accepts it, so the body reaches the model.
    body = (
        '{"daily_cap": 10, "daily_minutes": 5, "seconds_per_item": 20, '
        '"interval_bias": 1.0, "target_retention": NaN}'
    )
    put = client.put(
        f"{STUDY_PREFIX}/profile",
        content=body,
        headers={**headers, "content-type": "application/json"},
    )
    assert put.status_code == 422
    assert client.get(f"{STUDY_PREFIX}/profile", headers=headers).json() == {
        "daily_cap": DEFAULT_PROFILE.daily_cap,
        "daily_minutes": DEFAULT_PROFILE.daily_minutes,
        "seconds_per_item": DEFAULT_PROFILE.seconds_per_item,
        "interval_bias": DEFAULT_PROFILE.interval_bias,
        "target_retention": DEFAULT_PROFILE.target_retention,
        "notify": DEFAULT_PROFILE.notify,
    }


def test_known_lists_only_own_states(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    ids = _seed_point(db, user_a)
    with db.connect() as conn:
        seed_known(conn, user_a, ids["concept"], "known", "provisional", "quiz")
    listed = client.get(f"{STUDY_PREFIX}/known", headers=headers_a).json()
    assert [row["concept_id"] for row in listed] == [ids["concept"]]
    assert listed[0]["state"] == "known"
    assert client.get(f"{STUDY_PREFIX}/known", headers=headers_b).json() == []


def test_ask_poll_is_own_only(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    with db.connect() as conn:
        job_id = queue_ask(conn, user_a, STUDY_QUICK, GRADE, "grade this", {})
    own = client.get(f"{STUDY_PREFIX}/asks/{job_id}", headers=headers_a)
    assert own.status_code == 200
    assert own.json()["job_id"] == job_id
    assert own.json()["status"] == "pending"
    assert client.get(f"{STUDY_PREFIX}/asks/{job_id}", headers=headers_b).status_code == 404
    assert client.get(f"{STUDY_PREFIX}/asks/999999", headers=headers_a).status_code == 404


def test_ask_poll_requires_token(client: TestClient) -> None:
    assert client.get(f"{STUDY_PREFIX}/asks/1").status_code == 401
    assert client.get(f"{STUDY_PREFIX}/known").status_code == 401
    assert client.get(f"{STUDY_PREFIX}/profile").status_code == 401


def test_grade_read_is_pending_for_own_grade_ask_only(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    ids = _seed_point(db, user_a)
    with db.connect() as conn:
        conn.execute("UPDATE kg_points SET quote = %s WHERE id = %s", (POINT_QUOTE, ids["point"]))
        grade_job = queue_ask(
            conn, user_a, STUDY_QUICK, GRADE, "grade this", {"point": ids["point"]}
        )
        other_job = queue_ask(conn, user_a, STUDY_QUICK, REWRITE, "rewrite this", {})
    own = client.get(f"{STUDY_PREFIX}/asks/{grade_job}/grade", headers=headers_a)
    assert own.status_code == 200
    assert own.json()["status"] == "pending"
    assert own.json()["ask_id"] == grade_job
    assert own.json()["verdict"] is None
    assert own.json()["quote"] == POINT_QUOTE
    assert (
        client.get(f"{STUDY_PREFIX}/asks/{grade_job}/grade", headers=headers_b).status_code == 404
    )
    assert (
        client.get(f"{STUDY_PREFIX}/asks/{other_job}/grade", headers=headers_a).status_code == 404
    )
    assert client.get(f"{STUDY_PREFIX}/asks/999999/grade", headers=headers_a).status_code == 404


def test_grade_read_is_graded_with_verdict_and_quote(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    ids = _seed_point(db, user_a)
    with db.connect() as conn:
        conn.execute("UPDATE kg_points SET quote = %s WHERE id = %s", (POINT_QUOTE, ids["point"]))
        grade_job = queue_ask(
            conn, user_a, STUDY_QUICK, GRADE, "grade this", {"point": ids["point"]}
        )
        conn.execute(
            "UPDATE jobs SET status = 'done', output = %s::jsonb WHERE id = %s",
            (json.dumps({"raw": "GRADE|wrong|misses the point\n"}), grade_job),
        )
    graded = client.get(f"{STUDY_PREFIX}/asks/{grade_job}/grade", headers=headers_a)
    assert graded.status_code == 200
    assert graded.json()["status"] == "graded"
    assert graded.json()["verdict"] == "wrong"
    assert graded.json()["quote"] == POINT_QUOTE


def test_grade_read_of_foreign_private_point_is_404_without_quote(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, _ = bearer_and_user(db, "bob")
    ids = _seed_point(db, user_a)
    private_quote = "Bob's private quote, never shown to alice."
    with db.connect() as conn:
        conn.execute(
            "UPDATE kg_points SET quote = %s, owner_user_id = %s WHERE id = %s",
            (private_quote, user_b, ids["point"]),
        )
        grade_job = queue_ask(
            conn, user_a, STUDY_QUICK, GRADE, "grade this", {"point": ids["point"]}
        )
    response = client.get(f"{STUDY_PREFIX}/asks/{grade_job}/grade", headers=headers_a)
    assert response.status_code == 404
    assert private_quote not in response.text


def test_wrong_attempt_on_point_keeps_known_and_opens_lower_question(
    client: TestClient, db: ScratchDatabase
) -> None:
    user, headers = bearer_and_user(db, "alice")
    ids = _seed_point(db, user)
    with db.connect() as conn:
        seed_known(conn, user, ids["concept"], "known", "provisional", "quiz")
    wrong = client.post(
        f"{STUDY_PREFIX}/attempts",
        json=_attempt_body(ids, verdict="wrong", asked="what is a cell?", answer="a tissue"),
        headers=headers,
    )
    assert wrong.status_code == 201
    known = client.get(f"{STUDY_PREFIX}/known", headers=headers).json()
    assert [(row["concept_id"], row["state"]) for row in known] == [(ids["concept"], "known")]
    with db.connect() as conn:
        questions = open_questions(conn, user)
    assert [(q.concept_id, q.asked, q.answer) for q in questions] == [
        (ids["concept"], "what is a cell?", "a tissue")
    ]


def test_wrong_attempt_on_concept_keeps_known_and_opens_lower_question(
    client: TestClient, db: ScratchDatabase
) -> None:
    user, headers = bearer_and_user(db, "alice")
    ids = _seed_point(db, user)
    with db.connect() as conn:
        seed_known(conn, user, ids["concept"], "known", "provisional", "quiz")
    body = {
        "mode": "quiz",
        "qtype": "recall",
        "verdict": "wrong",
        "grader": "exact",
        "concept_id": ids["concept"],
        "asked": "what is a cell?",
        "answer": "a tissue",
    }
    assert client.post(f"{STUDY_PREFIX}/attempts", json=body, headers=headers).status_code == 201
    known = client.get(f"{STUDY_PREFIX}/known", headers=headers).json()
    assert [(row["concept_id"], row["state"]) for row in known] == [(ids["concept"], "known")]
    with db.connect() as conn:
        questions = open_questions(conn, user)
    assert [(q.concept_id, q.asked, q.answer) for q in questions] == [
        (ids["concept"], "what is a cell?", "a tissue")
    ]
