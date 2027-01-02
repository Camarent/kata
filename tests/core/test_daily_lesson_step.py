"""Daily next step names the next lesson of an accepted path: started paths on an active track,
the next lesson after a check answer, and nothing else changes; against a real migrated Postgres."""

from __future__ import annotations

from datetime import date
from typing import Any

from fastapi.testclient import TestClient
from kata_core.planning.goals_store import add_source, attach_concepts, create_goal
from kata_core.planning.tracks_store import create_track
from psycopg.types.json import Jsonb
from support.concepts import seed_concept
from support.oidc import bearer_and_user, bearer_for
from support.scratch_db import ScratchDatabase

DAILY = "/v1/study/daily"
LAST_SEEN = "2000-01-01T00:00:00+00:00"
DUE_PAST = "2000-01-01T00:00:00+00:00"


def _headers(db: ScratchDatabase, name: str) -> dict[str, str]:
    return bearer_for(db, name)


def _user_id(db: ScratchDatabase, name: str) -> int:
    return bearer_and_user(db, name)[0]


def _concept(db: ScratchDatabase, user_id: int, name: str) -> int:
    with db.connect() as conn:
        return seed_concept(conn, name, user_id)


def _goal(
    db: ScratchDatabase, user_id: int, goal_name: str, concept_ids: list[int]
) -> tuple[int, int]:
    """A track and a goal of `user_id` with one source on `concept_ids`; returns (track, goal) ids."""
    with db.connect() as conn:
        track = create_track(conn, user_id, f"Track {goal_name}", date(2027, 6, 30), 0, [])
        goal = create_goal(conn, user_id, track.id, goal_name, None)
        assert goal is not None
        source = add_source(conn, user_id, goal.id, "text", "notes", "body")
        assert source is not None
        attach_concepts(conn, user_id, goal.id, source.id, concept_ids)
    return track.id, goal.id


def _start_path(
    client: TestClient,
    headers: dict[str, str],
    track_id: int,
    goal_id: int,
    outline: list[tuple[str, list[int]]] | None = None,
) -> int:
    """Plan the goal's path, give it the `outline` lessons (title, concept ids) when set, and start it."""
    planned = client.post(f"/v1/tracks/{track_id}/goals/{goal_id}/course", headers=headers)
    assert planned.status_code == 201, planned.text
    course_id: int = planned.json()["course_id"]
    if outline is not None:
        lessons = [{"id": None, "title": title, "concept_ids": ids} for title, ids in outline]
        replaced = client.put(
            f"/v1/courses/{course_id}/path/outline", json={"lessons": lessons}, headers=headers
        )
        assert replaced.status_code == 200, replaced.text
    started = client.post(f"/v1/courses/{course_id}/path/start", headers=headers)
    assert started.status_code == 200, started.text
    return course_id


def _lessons(client: TestClient, headers: dict[str, str], course_id: int) -> list[dict[str, Any]]:
    resp = client.get(f"/v1/courses/{course_id}/path", headers=headers)
    assert resp.status_code == 200, resp.text
    lessons: list[dict[str, Any]] = resp.json()["lessons"]
    return lessons


def _ready(db: ScratchDatabase, lesson_id: int, concept_id: int) -> None:
    """Give a lesson one check question (no model): the lesson is then `ready`."""
    content = {
        "explanation": "x",
        "quotes": [],
        "example": "e",
        "practice": [],
        "check": [
            {
                "concept_id": str(concept_id),
                "question": "Which?",
                "choices": ["a", "b"],
                "answer_index": 1,
            }
        ],
    }
    with db.connect() as conn:
        conn.execute(
            "UPDATE course_lesson SET content = %s WHERE id = %s", (Jsonb(content), lesson_id)
        )


def _finish(db: ScratchDatabase, lesson_id: int) -> None:
    """Record the right answer of a lesson's only check question: the lesson is `done`."""
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO course_lesson_answer (lesson_id, question_index, choice, correct) "
            "VALUES (%s, 0, 1, true)",
            (lesson_id,),
        )


def _next_step(client: TestClient, headers: dict[str, str]) -> dict[str, Any] | None:
    response = client.get(DAILY, headers=headers)
    assert response.status_code == 200, response.text
    step: dict[str, Any] | None = response.json()["next_step"]
    return step


def _due_point(db: ScratchDatabase, user_id: int, concept_id: int) -> None:
    """One review point of the user that is due now: the day holds it, so no next step."""
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key, "
            "owner_user_id) VALUES (%s, 'due?', 'a', 'core', 'recall', 'due-key', NULL) RETURNING id",
            (concept_id,),
        ).fetchone()
        assert row is not None
        point_id = int(row[0])
        source = conn.execute(
            "INSERT INTO kg_sources (user_id, page_key, url) VALUES (%s, 'page-due', 'https://example.org') "
            "RETURNING id",
            (user_id,),
        ).fetchone()
        assert source is not None
        conn.execute(
            "INSERT INTO kg_point_sources (point_id, source_id) VALUES (%s, %s)",
            (point_id, source[0]),
        )
        conn.execute(
            "INSERT INTO study_point_state (user_id, point_id, stability, difficulty, last_seen, "
            "next_review) VALUES (%s, %s, 2.0, 5.0, %s, %s)",
            (user_id, point_id, LAST_SEEN, DUE_PAST),
        )


def test_empty_day_names_the_next_lesson_of_the_started_path(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    user = _user_id(db, "ana")
    first, second = _concept(db, user, "vpc"), _concept(db, user, "iam")
    track_id, goal_id = _goal(db, user, "AWS", [first, second])
    course_id = _start_path(client, headers, track_id, goal_id)
    lessons = _lessons(client, headers, course_id)

    step = _next_step(client, headers)

    assert step is not None
    assert step["kind"] == "lesson"
    assert step["goal_name"] == "AWS"
    assert step["course_id"] == course_id
    assert step["lesson_id"] == lessons[0]["id"]
    assert step["lesson_title"] == lessons[0]["title"]
    assert step["concept_id"] is None


def test_due_point_still_wins_over_the_lesson(client: TestClient, db: ScratchDatabase) -> None:
    headers = _headers(db, "ana")
    user = _user_id(db, "ana")
    concept = _concept(db, user, "vpc")
    track_id, goal_id = _goal(db, user, "AWS", [concept])
    _start_path(client, headers, track_id, goal_id)
    _due_point(db, user, concept)

    response = client.get(DAILY, headers=headers)

    assert response.status_code == 200, response.text
    assert len(response.json()["items"]) == 1
    assert response.json()["next_step"] is None


def test_path_not_started_changes_nothing(client: TestClient, db: ScratchDatabase) -> None:
    headers = _headers(db, "ana")
    user = _user_id(db, "ana")
    concept = _concept(db, user, "vpc")
    track_id, goal_id = _goal(db, user, "AWS", [concept])
    client.post(f"/v1/tracks/{track_id}/goals/{goal_id}/course", headers=headers)

    step = _next_step(client, headers)

    assert step is not None
    assert step["kind"] == "read"
    assert step["lesson_id"] is None


def test_paused_track_path_changes_nothing(client: TestClient, db: ScratchDatabase) -> None:
    headers = _headers(db, "ana")
    user = _user_id(db, "ana")
    concept = _concept(db, user, "vpc")
    track_id, goal_id = _goal(db, user, "AWS", [concept])
    _start_path(client, headers, track_id, goal_id)
    with db.connect() as conn:
        conn.execute("UPDATE track SET status = 'paused' WHERE id = %s", (track_id,))

    step = _next_step(client, headers)

    assert step is None


def test_another_users_started_path_is_not_named(client: TestClient, db: ScratchDatabase) -> None:
    ana = _headers(db, "ana")
    ana_user = _user_id(db, "ana")
    track_id, goal_id = _goal(db, ana_user, "AWS", [_concept(db, ana_user, "vpc")])
    _start_path(client, headers=ana, track_id=track_id, goal_id=goal_id)
    bo = _headers(db, "bo")

    assert _next_step(client, bo) is None


def test_finished_older_path_does_not_hide_a_newer_path(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    user = _user_id(db, "ana")
    old_track, old_goal = _goal(db, user, "Old", [_concept(db, user, "vpc")])
    old_course = _start_path(client, headers, old_track, old_goal)
    for lesson in _lessons(client, headers, old_course):
        _ready(db, lesson["id"], _concept(db, user, f"old-{lesson['id']}"))
        _finish(db, lesson["id"])
    new_track, new_goal = _goal(db, user, "New", [_concept(db, user, "iam")])
    new_course = _start_path(client, headers, new_track, new_goal)
    new_lessons = _lessons(client, headers, new_course)

    step = _next_step(client, headers)

    assert step is not None
    assert step["kind"] == "lesson"
    assert step["goal_name"] == "New"
    assert step["course_id"] == new_course
    assert step["lesson_id"] == new_lessons[0]["id"]


def test_after_last_check_answer_the_following_lesson_is_named(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    user = _user_id(db, "ana")
    first, second = _concept(db, user, "vpc"), _concept(db, user, "iam")
    track_id, goal_id = _goal(db, user, "AWS", [first, second])
    course_id = _start_path(
        client, headers, track_id, goal_id, [("Vpc", [first]), ("Iam", [second])]
    )
    lessons = _lessons(client, headers, course_id)
    assert len(lessons) == 2
    _ready(db, lessons[0]["id"], first)
    _ready(db, lessons[1]["id"], second)

    answered = client.post(
        f"/v1/courses/{course_id}/lessons/{lessons[0]['id']}/check",
        json={"question": 0, "choice": 1},
        headers=headers,
    )
    step = _next_step(client, headers)

    assert answered.status_code == 200, answered.text
    assert step is not None
    assert step["lesson_id"] == lessons[1]["id"]
    assert step["lesson_title"] == lessons[1]["title"]
