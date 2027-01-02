"""API course path: plan a goal's path, read it, edit its outline, start it; drills and foreign
courses answer 404; regenerate refuses a path; user scope, against a real migrated Postgres."""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.config import Config
from psycopg.types.json import Jsonb
from support.oidc import FakeOidcValidator, bearer_for
from support.scratch_db import ScratchDatabase


def _headers(db: ScratchDatabase, name: str) -> dict[str, str]:
    return bearer_for(db, name)


def _track(client: TestClient, headers: dict[str, str]) -> int:
    resp = client.post(
        "/v1/tracks", json={"name": "py", "deadline": "2030-01-01", "items": []}, headers=headers
    )
    assert resp.status_code == 201, resp.text
    track_id: int = resp.json()["id"]
    return track_id


def _concept(client: TestClient, headers: dict[str, str], label: str) -> int:
    topic = client.post("/topics", json={"category": "lang", "label": "Lang"}, headers=headers)
    assert topic.status_code == 200
    resp = client.post(
        "/concepts", json={"topic_id": topic.json()["id"], "label": label}, headers=headers
    )
    assert resp.status_code == 200
    concept_id: int = resp.json()["id"]
    return concept_id


def _mark(client: TestClient, headers: dict[str, str], concept_id: int, state: str) -> None:
    resp = client.put(f"/concepts/{concept_id}/mark", json={"state": state}, headers=headers)
    assert resp.status_code == 200, resp.text


def _goal(client: TestClient, headers: dict[str, str], track_id: int, name: str = "AWS") -> int:
    resp = client.post(
        f"/v1/tracks/{track_id}/goals", json={"name": name, "deadline": None}, headers=headers
    )
    assert resp.status_code == 201, resp.text
    goal_id: int = resp.json()["id"]
    return goal_id


def _add_source(
    client: TestClient, headers: dict[str, str], track_id: int, goal_id: int, concept_ids: list[int]
) -> None:
    body = {"kind": "text", "label": "notes", "body": "ec2 vpc iam", "concept_ids": concept_ids}
    resp = client.post(f"/v1/tracks/{track_id}/goals/{goal_id}/sources", json=body, headers=headers)
    assert resp.status_code == 201, resp.text


def _goal_with_sources(
    client: TestClient, headers: dict[str, str], concept_ids: list[int], name: str = "AWS"
) -> tuple[int, int]:
    track_id = _track(client, headers)
    goal_id = _goal(client, headers, track_id, name)
    _add_source(client, headers, track_id, goal_id, concept_ids)
    return track_id, goal_id


def _plan(client: TestClient, headers: dict[str, str], track_id: int, goal_id: int) -> Any:
    return client.post(f"/v1/tracks/{track_id}/goals/{goal_id}/course", headers=headers)


def _drill(client: TestClient, headers: dict[str, str], title: str, concept_ids: list[int]) -> int:
    resp = client.post(
        "/v1/courses", json={"title": title, "concept_ids": concept_ids}, headers=headers
    )
    assert resp.status_code == 202, resp.text
    course_id: int = resp.json()["id"]
    return course_id


def _count(db: ScratchDatabase, sql: str, params: tuple[Any, ...] = ()) -> int:
    with db.connect() as conn:
        row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


def _path(client: TestClient, headers: dict[str, str], course_id: int) -> Any:
    resp = client.get(f"/v1/courses/{course_id}/path", headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _outline(lessons: list[dict[str, Any]]) -> dict[str, Any]:
    return {"lessons": lessons}


def _set_content(db: ScratchDatabase, lesson_id: int, concept_id: int) -> None:
    """Give a lesson a generated check question (no model): the lesson is then `ready`."""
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
        conn.commit()


def _answer(db: ScratchDatabase, lesson_id: int, choice: int, correct: bool) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO course_lesson_answer (lesson_id, question_index, choice, correct) "
            "VALUES (%s, 0, %s, %s)",
            (lesson_id, choice, correct),
        )
        conn.commit()


def test_plan_creates_path_titled_with_goal_name_and_queues_no_job(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    vpc = _concept(client, headers, "vpc")
    iam = _concept(client, headers, "iam")
    track_id, goal_id = _goal_with_sources(client, headers, [vpc, iam])

    resp = _plan(client, headers, track_id, goal_id)

    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["title"] == "AWS"
    assert body["goal_id"] == goal_id
    assert body["accepted"] is False
    assert body["next_lesson_id"] is None
    planned = {cid for lesson in body["lessons"] for cid in (c["id"] for c in lesson["concepts"])}
    assert planned == {vpc, iam}
    assert all(lesson["check"] == [] for lesson in body["lessons"])
    assert _count(db, "SELECT count(*) FROM jobs") == 0


def test_plan_again_answers_200_with_the_same_path_and_no_second_one(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    track_id, goal_id = _goal_with_sources(client, headers, [_concept(client, headers, "vpc")])
    first = _plan(client, headers, track_id, goal_id)

    second = _plan(client, headers, track_id, goal_id)

    assert first.status_code == 201, first.text
    assert second.status_code == 200, second.text
    assert second.json()["course_id"] == first.json()["course_id"]
    assert _count(db, "SELECT count(*) FROM course WHERE kind = 'path'") == 1


def test_plan_foreign_track_or_goal_is_404(client: TestClient, db: ScratchDatabase) -> None:
    ana, bob = _headers(db, "ana"), _headers(db, "bob")
    track_id, goal_id = _goal_with_sources(client, ana, [_concept(client, ana, "vpc")])

    assert _plan(client, bob, track_id, goal_id).status_code == 404
    assert _plan(client, ana, track_id + 999, goal_id).status_code == 404
    assert _count(db, "SELECT count(*) FROM course") == 0


def test_plan_goal_without_source_is_409_no_sources_and_writes_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    track_id = _track(client, headers)
    goal_id = _goal(client, headers, track_id)

    resp = _plan(client, headers, track_id, goal_id)

    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "no_sources"
    assert _count(db, "SELECT count(*) FROM course") == 0


def test_plan_with_every_concept_known_is_422_nothing_to_study(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    known = _concept(client, headers, "vpc")
    _mark(client, headers, known, "known")
    track_id, goal_id = _goal_with_sources(client, headers, [known])

    resp = _plan(client, headers, track_id, goal_id)

    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "nothing_to_study"
    assert _count(db, "SELECT count(*) FROM course") == 0


def test_plan_with_a_course_of_the_same_title_is_409_course_name_taken(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    concept = _concept(client, headers, "vpc")
    _drill(client, headers, "AWS", [concept])
    track_id, goal_id = _goal_with_sources(client, headers, [concept])

    resp = _plan(client, headers, track_id, goal_id)

    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "course_name_taken"
    assert _count(db, "SELECT count(*) FROM course WHERE kind = 'path'") == 0


def test_plan_at_the_course_limit_is_409_course_limit(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _headers(db, "ana")
    concept = _concept(client, headers, "vpc")
    _drill(client, headers, "drill", [concept])
    trainer = {**cfg.sections["trainer"], "max_courses_per_user": 1}
    monkeypatch.setattr(client.app.state, "cfg", Config({**cfg.sections, "trainer": trainer}))
    track_id, goal_id = _goal_with_sources(client, headers, [concept])

    resp = _plan(client, headers, track_id, goal_id)

    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "course_limit"
    assert _count(db, "SELECT count(*) FROM course WHERE kind = 'path'") == 0


def test_get_path_lists_lessons_and_hides_right_index_until_answered(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    concept = _concept(client, headers, "vpc")
    track_id, goal_id = _goal_with_sources(client, headers, [concept])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    lesson_id = _path(client, headers, course_id)["lessons"][0]["id"]
    _set_content(db, lesson_id, concept)

    before = _path(client, headers, course_id)["lessons"][0]
    assert before["status"] == "ready"
    assert before["check"][0]["answered"] is False
    assert before["check"][0]["question"] == "Which?"
    assert before["check"][0]["choices"] == ["a", "b"]
    assert before["check"][0]["right_index"] is None
    assert before["check"][0]["choice"] is None
    assert before["check"][0]["correct"] is None
    assert "answer_index" not in before["check"][0]

    _answer(db, lesson_id, choice=0, correct=False)
    after = _path(client, headers, course_id)["lessons"][0]
    assert after["check"][0]["answered"] is True
    assert after["check"][0]["choice"] == 0
    assert after["check"][0]["correct"] is False
    assert after["check"][0]["right_index"] == 1
    assert after["status"] == "done"


def test_check_question_carries_the_id_of_its_own_concept(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    concept = _concept(client, headers, "vpc")
    track_id, goal_id = _goal_with_sources(client, headers, [concept])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    lesson_id = _path(client, headers, course_id)["lessons"][0]["id"]
    _set_content(db, lesson_id, concept)

    lesson = _path(client, headers, course_id)["lessons"][0]

    assert lesson["check"][0]["concept_id"] == concept


def test_get_path_of_a_drill_or_a_foreign_course_is_404(
    client: TestClient, db: ScratchDatabase
) -> None:
    ana, bob = _headers(db, "ana"), _headers(db, "bob")
    drill_id = _drill(client, ana, "drill", [_concept(client, ana, "vpc")])

    assert client.get(f"/v1/courses/{drill_id}/path", headers=ana).status_code == 404
    assert client.get(f"/v1/courses/{drill_id}/path", headers=bob).status_code == 404


def test_outline_rename_reorder_remove_and_add_are_kept(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    vpc = _concept(client, headers, "vpc")
    iam = _concept(client, headers, "iam")
    known = _concept(client, headers, "s3")
    _mark(client, headers, known, "known")  # in the goal, not in the outline: free to add
    track_id, goal_id = _goal_with_sources(client, headers, [vpc, iam, known])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    first = _path(client, headers, course_id)["lessons"][0]
    url = f"/v1/courses/{course_id}/path/outline"
    planned = [c["id"] for c in first["concepts"]]

    renamed = client.put(
        url,
        json=_outline(
            [
                {"id": None, "title": "Buckets", "concept_ids": [known]},
                {"id": first["id"], "title": "  Networks  ", "concept_ids": planned},
            ]
        ),
        headers=headers,
    )

    assert renamed.status_code == 200, renamed.text
    lessons = renamed.json()["lessons"]
    assert [lesson["title"] for lesson in lessons] == ["Buckets", "Networks"]
    assert lessons[1]["id"] == first["id"]
    added_id = lessons[0]["id"]

    removed = client.put(
        url,
        json=_outline([{"id": added_id, "title": "Buckets", "concept_ids": [known]}]),
        headers=headers,
    )

    assert removed.status_code == 200, removed.text
    assert [lesson["id"] for lesson in removed.json()["lessons"]] == [added_id]


def _written_path(
    client: TestClient, db: ScratchDatabase
) -> tuple[dict[str, str], int, dict[str, Any]]:
    """A path whose first lesson has content, so the course has source files: (headers, course id, lesson)."""
    headers = _headers(db, "ana")
    vpc = _concept(client, headers, "vpc")
    track_id, goal_id = _goal_with_sources(client, headers, [vpc])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    first = _path(client, headers, course_id)["lessons"][0]
    _set_content(db, first["id"], vpc)
    return headers, course_id, first


def _course_json(db: ScratchDatabase, course_id: int) -> dict[str, Any]:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT content FROM course_file WHERE course_id = %s AND path = 'course.json'",
            (course_id,),
        ).fetchone()
    assert row is not None
    return json.loads(row[0])


def test_rename_of_a_written_lesson_rewrites_the_course_files(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers, course_id, first = _written_path(client, db)
    concept_ids = [concept["id"] for concept in first["concepts"]]

    renamed = client.put(
        f"/v1/courses/{course_id}/path/outline",
        json=_outline([{"id": first["id"], "title": "Networks", "concept_ids": concept_ids}]),
        headers=headers,
    )

    assert renamed.status_code == 200, renamed.text
    assert [unit["title"] for unit in _course_json(db, course_id)["units"]] == ["1. Networks"]


def test_rename_of_a_written_lesson_queues_the_publish_when_learn_is_on(
    db: ScratchDatabase, cfg: Config
) -> None:
    sections = {name: dict(items) for name, items in cfg.sections.items()}
    sections["learn_api"]["base_url"] = "https://learn.test"
    app = create_app(Config(sections=sections))

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    with TestClient(app) as client:
        headers, course_id, first = _written_path(client, db)
        concept_ids = [concept["id"] for concept in first["concepts"]]
        renamed = client.put(
            f"/v1/courses/{course_id}/path/outline",
            json=_outline([{"id": first["id"], "title": "Networks", "concept_ids": concept_ids}]),
            headers=headers,
        )

    assert renamed.status_code == 200, renamed.text
    with db.connect() as conn:
        state = conn.execute(
            "SELECT publish_state FROM course WHERE id = %s", (course_id,)
        ).fetchone()
        jobs = conn.execute(
            "SELECT count(*) FROM jobs WHERE kind = 'course.publish' "
            "AND payload::jsonb ->> 'course_id' = %s",
            (str(course_id),),
        ).fetchone()
    assert state is not None and state[0] == "queued"
    assert jobs is not None and int(jobs[0]) == 1


def test_outline_save_keeps_a_started_lesson_after_a_concept_is_detached(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    vpc = _concept(client, headers, "vpc")
    iam = _concept(client, headers, "iam")
    track_id, goal_id = _goal_with_sources(client, headers, [vpc, iam])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    started = client.post(f"/v1/courses/{course_id}/path/start", headers=headers)
    assert started.status_code == 200, started.text
    lesson = _path(client, headers, course_id)["lessons"][0]
    assert iam in [c["id"] for c in lesson["concepts"]]
    opened = client.post(f"/v1/courses/{course_id}/lessons/{lesson['id']}/open", headers=headers)
    assert opened.status_code == 202, opened.text
    detached = client.delete(
        f"/v1/tracks/{track_id}/goals/{goal_id}/concepts/{iam}", headers=headers
    )
    assert detached.status_code in (200, 204), detached.text
    kept = [c["id"] for c in lesson["concepts"]]

    resp = client.put(
        f"/v1/courses/{course_id}/path/outline",
        json=_outline([{"id": lesson["id"], "title": lesson["title"], "concept_ids": kept}]),
        headers=headers,
    )

    assert resp.status_code == 200, resp.text


def test_outline_refusals_write_nothing(client: TestClient, db: ScratchDatabase) -> None:
    headers = _headers(db, "ana")
    vpc = _concept(client, headers, "vpc")
    iam = _concept(client, headers, "iam")
    outsider = _concept(client, headers, "other")
    track_id, goal_id = _goal_with_sources(client, headers, [vpc, iam])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    before = _path(client, headers, course_id)
    url = f"/v1/courses/{course_id}/path/outline"
    cases = [
        _outline([]),
        _outline([{"id": None, "title": "   ", "concept_ids": [vpc]}]),
        _outline([{"id": None, "title": "x" * 121, "concept_ids": [vpc]}]),
        _outline([{"id": None, "title": "Bad", "concept_ids": [outsider]}]),
        _outline(
            [
                {"id": None, "title": "One", "concept_ids": [vpc]},
                {"id": None, "title": "Two", "concept_ids": [vpc]},
            ]
        ),
    ]
    for body in cases:
        resp = client.put(url, json=body, headers=headers)
        assert resp.status_code == 422, (body, resp.text)

    assert _path(client, headers, course_id) == before


def test_outline_lesson_without_concepts_is_422_empty_concepts(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    vpc = _concept(client, headers, "vpc")
    track_id, goal_id = _goal_with_sources(client, headers, [vpc])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    before = _path(client, headers, course_id)

    resp = client.put(
        f"/v1/courses/{course_id}/path/outline",
        json=_outline([{"id": None, "title": "Empty", "concept_ids": []}]),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "empty_concepts"
    assert resp.json()["detail"]["message"]
    assert _path(client, headers, course_id) == before


def test_outline_lesson_id_sent_twice_is_422_lesson_id_repeated(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    vpc = _concept(client, headers, "vpc")
    iam = _concept(client, headers, "iam")
    track_id, goal_id = _goal_with_sources(client, headers, [vpc, iam])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    before = _path(client, headers, course_id)
    lesson_id = before["lessons"][0]["id"]

    resp = client.put(
        f"/v1/courses/{course_id}/path/outline",
        json=_outline(
            [
                {"id": lesson_id, "title": "One", "concept_ids": [vpc]},
                {"id": lesson_id, "title": "Two", "concept_ids": [iam]},
            ]
        ),
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "lesson_id_repeated"
    assert resp.json()["detail"]["message"]
    assert _path(client, headers, course_id) == before


def test_outline_removing_a_started_lesson_is_409_lesson_started(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    vpc = _concept(client, headers, "vpc")
    track_id, goal_id = _goal_with_sources(client, headers, [vpc])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    lesson = _path(client, headers, course_id)["lessons"][0]
    _set_content(db, lesson["id"], vpc)

    resp = client.put(
        f"/v1/courses/{course_id}/path/outline",
        json=_outline([{"id": None, "title": "Fresh", "concept_ids": [vpc]}]),
        headers=headers,
    )

    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "lesson_started"
    assert [item["id"] for item in _path(client, headers, course_id)["lessons"]] == [lesson["id"]]


def test_start_accepts_the_outline_and_repeat_keeps_the_first_time(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    track_id, goal_id = _goal_with_sources(client, headers, [_concept(client, headers, "vpc")])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    first_lesson = _path(client, headers, course_id)["lessons"][0]["id"]

    first = client.post(f"/v1/courses/{course_id}/path/start", headers=headers)
    accepted_at = _count(
        db,
        "SELECT extract(epoch FROM outline_accepted_at)::bigint FROM course WHERE id = %s",
        (course_id,),
    )
    second = client.post(f"/v1/courses/{course_id}/path/start", headers=headers)
    repeated_at = _count(
        db,
        "SELECT extract(epoch FROM outline_accepted_at)::bigint FROM course WHERE id = %s",
        (course_id,),
    )

    assert first.status_code == 200, first.text
    assert first.json()["accepted"] is True
    assert first.json()["next_lesson_id"] == first_lesson
    assert second.status_code == 200, second.text
    assert repeated_at == accepted_at


def test_course_kind_is_drill_and_regenerate_of_a_path_is_409_and_changes_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    drill = client.post(
        "/v1/courses",
        json={"title": "drill", "concept_ids": [_concept(client, headers, "vpc")]},
        headers=headers,
    )
    assert drill.status_code == 202, drill.text
    assert drill.json()["kind"] == "drill"

    vpc = _concept(client, headers, "iam")
    track_id, goal_id = _goal_with_sources(client, headers, [vpc])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    version_before = _count(db, "SELECT version FROM course WHERE id = %s", (course_id,))

    preview = client.get(f"/v1/courses/{course_id}/regenerate-preview", headers=headers)
    regen = client.post(f"/v1/courses/{course_id}/regenerate", headers=headers)

    assert preview.status_code == 409
    assert preview.json()["detail"]["code"] == "course_is_path"
    assert regen.status_code == 409
    assert regen.json()["detail"]["code"] == "course_is_path"
    assert _count(db, "SELECT version FROM course WHERE id = %s", (course_id,)) == version_before
    assert _count(db, "SELECT count(*) FROM jobs") == 1  # only the drill's job


def test_another_user_reads_or_changes_no_path(client: TestClient, db: ScratchDatabase) -> None:
    ana, bob = _headers(db, "ana"), _headers(db, "bob")
    vpc = _concept(client, ana, "vpc")
    track_id, goal_id = _goal_with_sources(client, ana, [vpc])
    course_id = _plan(client, ana, track_id, goal_id).json()["course_id"]

    assert client.get(f"/v1/courses/{course_id}/path", headers=bob).status_code == 404
    assert (
        client.put(
            f"/v1/courses/{course_id}/path/outline",
            json=_outline([{"id": None, "title": "Mine", "concept_ids": [vpc]}]),
            headers=bob,
        ).status_code
        == 404
    )
    assert client.post(f"/v1/courses/{course_id}/path/start", headers=bob).status_code == 404
    assert _count(db, "SELECT count(*) FROM course WHERE outline_accepted_at IS NOT NULL") == 0


def _goal_less_path(
    client: TestClient, headers: dict[str, str], concept_id: int
) -> tuple[int, int]:
    """Plan a path, then delete its track: the goal goes and the path keeps goal_id NULL.

    Returns the course id and the id of its first lesson.
    """
    track_id, goal_id = _goal_with_sources(client, headers, [concept_id])
    course_id = _plan(client, headers, track_id, goal_id).json()["course_id"]
    lesson_id = _path(client, headers, course_id)["lessons"][0]["id"]
    resp = client.delete(f"/v1/tracks/{track_id}", headers=headers)
    assert resp.status_code == 204, resp.text
    return course_id, lesson_id


def test_get_path_of_a_deleted_track_answers_200_with_no_goal(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    concept = _concept(client, headers, "vpc")
    course_id, _ = _goal_less_path(client, headers, concept)

    body = _path(client, headers, course_id)

    assert body["course_id"] == course_id
    assert body["goal_id"] is None
    assert len(body["lessons"]) == 1


def test_delete_course_of_a_deleted_track_removes_it(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    concept = _concept(client, headers, "vpc")
    course_id, _ = _goal_less_path(client, headers, concept)

    resp = client.delete(f"/v1/courses/{course_id}", headers=headers)

    assert resp.status_code == 204, resp.text
    assert _count(db, "SELECT count(*) FROM course WHERE id = %s", (course_id,)) == 0
    assert client.get(f"/v1/courses/{course_id}/path", headers=headers).status_code == 404


def test_outline_save_on_a_deleted_goal_path_is_409_goal_gone(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    concept = _concept(client, headers, "vpc")
    course_id, lesson_id = _goal_less_path(client, headers, concept)
    before = _path(client, headers, course_id)["lessons"]

    resp = client.put(
        f"/v1/courses/{course_id}/path/outline",
        json=_outline([{"id": lesson_id, "title": "renamed", "concept_ids": [concept]}]),
        headers=headers,
    )

    assert resp.status_code == 409, resp.text
    assert resp.json()["detail"]["code"] == "goal_gone"
    assert _path(client, headers, course_id)["lessons"] == before


def test_open_lesson_on_a_deleted_goal_path_is_409_goal_gone(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = _headers(db, "ana")
    concept = _concept(client, headers, "vpc")
    course_id, lesson_id = _goal_less_path(client, headers, concept)

    resp = client.post(f"/v1/courses/{course_id}/lessons/{lesson_id}/open", headers=headers)

    assert resp.status_code == 409, resp.text
    assert resp.json()["detail"]["code"] == "goal_gone"
    assert _count(db, "SELECT count(*) FROM jobs") == 0
