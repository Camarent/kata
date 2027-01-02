"""API lesson answers: open a lesson's job once, answer its check questions, and the evidence they leave.

Against a real migrated Postgres. A right answer scores the concept; a wrong answer on a Known concept
opens the lower question; the same answer again writes nothing; a path lesson reads done when answered.
"""

from __future__ import annotations

import json
from typing import Any

from fastapi.testclient import TestClient
from kata_core.trainer.lesson_job import LESSON_KIND
from psycopg.types.json import Jsonb
from support.oidc import bearer_and_user, bearer_for
from support.scratch_db import ScratchDatabase

ANSWER_QTYPE = "course_item"


def _concept(client: TestClient, headers: dict[str, str], label: str, topic: str = "Lang") -> int:
    """A concept in `topic`: the outline puts one lesson per topic, so two lessons need two topics."""
    topic_resp = client.post(
        "/topics", json={"category": topic.lower(), "label": topic}, headers=headers
    )
    assert topic_resp.status_code == 200
    resp = client.post(
        "/concepts", json={"topic_id": topic_resp.json()["id"], "label": label}, headers=headers
    )
    assert resp.status_code == 200
    concept_id: int = resp.json()["id"]
    return concept_id


def _mark(client: TestClient, headers: dict[str, str], concept_id: int, state: str) -> None:
    resp = client.put(f"/concepts/{concept_id}/mark", json={"state": state}, headers=headers)
    assert resp.status_code == 200, resp.text


def _count(db: ScratchDatabase, sql: str, params: tuple[Any, ...] = ()) -> int:
    with db.connect() as conn:
        row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


def _started_path(
    client: TestClient, db: ScratchDatabase, headers: dict[str, str], concept_ids: list[int]
) -> tuple[int, int, list[dict[str, Any]]]:
    """A track goal with a source on `concept_ids`, planned into a path and its outline accepted."""
    track = client.post(
        "/v1/tracks", json={"name": "py", "deadline": "2030-01-01", "items": []}, headers=headers
    )
    assert track.status_code == 201, track.text
    track_id = track.json()["id"]
    goal = client.post(
        f"/v1/tracks/{track_id}/goals", json={"name": "AWS", "deadline": None}, headers=headers
    )
    assert goal.status_code == 201, goal.text
    goal_id = goal.json()["id"]
    source = {"kind": "text", "label": "notes", "body": "ec2 vpc iam", "concept_ids": concept_ids}
    added = client.post(
        f"/v1/tracks/{track_id}/goals/{goal_id}/sources", json=source, headers=headers
    )
    assert added.status_code == 201, added.text
    plan = client.post(f"/v1/tracks/{track_id}/goals/{goal_id}/course", headers=headers)
    assert plan.status_code == 201, plan.text
    course_id: int = plan.json()["course_id"]
    start = client.post(f"/v1/courses/{course_id}/path/start", headers=headers)
    assert start.status_code == 200, start.text
    return course_id, goal_id, start.json()["lessons"]


def _check_item(
    concept_id: int, question: str = "Which?", choices: tuple[str, ...] = ("a", "b"), right: int = 1
) -> dict[str, Any]:
    return {
        "concept_id": str(concept_id),
        "question": question,
        "choices": list(choices),
        "answer_index": right,
    }


def _set_content(db: ScratchDatabase, lesson_id: int, items: list[dict[str, Any]]) -> None:
    """Give a lesson generated content with these check questions: the lesson is then `ready`."""
    content = {
        "explanation": "x",
        "quotes": [],
        "example": "e",
        "practice": [],
        "check": items,
    }
    with db.connect() as conn:
        conn.execute(
            "UPDATE course_lesson SET content = %s WHERE id = %s", (Jsonb(content), lesson_id)
        )
        conn.commit()


def _seed_mastery(db: ScratchDatabase, user_id: int, concept_id: int, score: float) -> None:
    """Score a concept high before any answer, as a trainer history would have left it."""
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO concept_mastery (user_id, concept_id, score, contrary_rows, updated_at) "
            "VALUES (%s, %s, %s, 0, now())",
            (user_id, concept_id, score),
        )
        conn.commit()


def _check(
    client: TestClient,
    headers: dict[str, str],
    course_id: int,
    lesson_id: int,
    question: int,
    choice: int,
) -> Any:
    return client.post(
        f"/v1/courses/{course_id}/lessons/{lesson_id}/check",
        json={"question": question, "choice": choice},
        headers=headers,
    )


def _lesson(path: dict[str, Any], lesson_id: int) -> dict[str, Any]:
    found: dict[str, Any] = next(item for item in path["lessons"] if item["id"] == lesson_id)
    return found


def test_open_queues_one_job_and_a_second_press_queues_none(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    course_id, _goal_id, lessons = _started_path(
        client, db, headers, [_concept(client, headers, "vpc")]
    )
    lesson_id = lessons[0]["id"]

    first = client.post(f"/v1/courses/{course_id}/lessons/{lesson_id}/open", headers=headers)
    second = client.post(f"/v1/courses/{course_id}/lessons/{lesson_id}/open", headers=headers)

    assert first.status_code == 202, first.text
    assert second.status_code == 202, second.text
    assert _lesson(first.json(), lesson_id)["status"] == "generating"
    assert _lesson(second.json(), lesson_id)["status"] == "generating"
    assert _count(db, "SELECT count(*) FROM jobs WHERE kind = %s", (LESSON_KIND,)) == 1


def _own_concept(client: TestClient, headers: dict[str, str], label: str) -> int:
    """A concept the caller owns (private), so it can be deleted, in the shared `Lang` topic."""
    topic_resp = client.post("/topics", json={"category": "lang", "label": "Lang"}, headers=headers)
    assert topic_resp.status_code == 200
    resp = client.post(
        "/concepts",
        json={"topic_id": topic_resp.json()["id"], "label": label, "private": True},
        headers=headers,
    )
    assert resp.status_code == 200, resp.text
    concept_id: int = resp.json()["id"]
    return concept_id


def test_open_after_the_lesson_concept_is_deleted_queues_its_job(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _own_concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    deleted = client.delete(f"/concepts/{vpc}", headers=headers)
    assert deleted.status_code == 204, deleted.text

    resp = client.post(f"/v1/courses/{course_id}/lessons/{lesson_id}/open", headers=headers)

    assert resp.status_code == 202, resp.text
    assert _lesson(resp.json(), lesson_id)["status"] == "generating"
    assert _count(db, "SELECT count(*) FROM jobs WHERE kind = %s", (LESSON_KIND,)) == 1


def test_check_after_the_lesson_concept_is_deleted_stores_the_answer(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _own_concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _set_content(db, lesson_id, [_check_item(vpc, right=1)])
    deleted = client.delete(f"/concepts/{vpc}", headers=headers)
    assert deleted.status_code == 204, deleted.text

    resp = _check(client, headers, course_id, lesson_id, 0, 1)

    assert resp.status_code == 200, resp.text
    assert resp.json()["correct"] is True
    assert _lesson(resp.json()["path"], lesson_id)["status"] == "done"
    assert (
        _count(db, "SELECT count(*) FROM course_lesson_answer WHERE lesson_id = %s", (lesson_id,))
        == 1
    )
    # No evidence is written for the deleted concept: its mastery row stays absent.
    assert _count(db, "SELECT count(*) FROM concept_mastery WHERE concept_id = %s", (vpc,)) == 0


def test_open_refusals_are_409_and_foreign_or_missing_is_404(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _concept(client, headers, "vpc")
    track = client.post(
        "/v1/tracks", json={"name": "py", "deadline": "2030-01-01", "items": []}, headers=headers
    ).json()["id"]
    goal = client.post(
        f"/v1/tracks/{track}/goals", json={"name": "AWS", "deadline": None}, headers=headers
    ).json()["id"]
    client.post(
        f"/v1/tracks/{track}/goals/{goal}/sources",
        json={"kind": "text", "label": "n", "body": "vpc", "concept_ids": [vpc]},
        headers=headers,
    )
    planned = client.post(f"/v1/tracks/{track}/goals/{goal}/course", headers=headers).json()
    course_id, lesson_id = planned["course_id"], planned["lessons"][0]["id"]

    not_started = client.post(f"/v1/courses/{course_id}/lessons/{lesson_id}/open", headers=headers)
    assert not_started.status_code == 409
    assert not_started.json()["detail"]["code"] == "outline_not_started"

    client.post(f"/v1/courses/{course_id}/path/start", headers=headers)
    with db.connect() as conn:
        conn.execute("DELETE FROM track_goal_source WHERE goal_id = %s", (goal,))
        conn.commit()
    no_source = client.post(f"/v1/courses/{course_id}/lessons/{lesson_id}/open", headers=headers)
    assert no_source.status_code == 409
    assert no_source.json()["detail"]["code"] == "no_sources"
    assert _count(db, "SELECT count(*) FROM jobs WHERE kind = %s", (LESSON_KIND,)) == 0

    other = bearer_for(db, "bob")
    foreign = client.post(f"/v1/courses/{course_id}/lessons/{lesson_id}/open", headers=other)
    assert foreign.status_code == 404
    missing = client.post(f"/v1/courses/{course_id}/lessons/999999/open", headers=headers)
    assert missing.status_code == 404


def test_check_before_content_is_409_and_bad_indexes_are_422(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    course_id, _goal_id, lessons = _started_path(
        client, db, headers, [_concept(client, headers, "vpc")]
    )
    lesson_id = lessons[0]["id"]

    not_ready = _check(client, headers, course_id, lesson_id, 0, 0)
    assert not_ready.status_code == 409
    assert not_ready.json()["detail"]["code"] == "lesson_not_ready"

    _set_content(db, lesson_id, [_check_item(_concept(client, headers, "iam"))])
    bad_question = _check(client, headers, course_id, lesson_id, 1, 0)
    bad_choice = _check(client, headers, course_id, lesson_id, 0, 2)
    assert bad_question.status_code == 422, bad_question.text
    assert bad_choice.status_code == 422, bad_choice.text
    assert _count(db, "SELECT count(*) FROM course_lesson_answer") == 0


def test_right_answer_shows_right_index_and_the_path_with_the_answer(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _set_content(db, lesson_id, [_check_item(vpc, right=1)])

    resp = _check(client, headers, course_id, lesson_id, 0, 1)

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["correct"] is True
    assert body["right_index"] == 1
    assert body["state"] in ("learning", "known")
    check = _lesson(body["path"], lesson_id)["check"][0]
    assert check["answered"] is True
    assert check["right_index"] == 1


def test_the_record_of_the_concept_shows_the_question_and_the_chosen_answer(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _set_content(
        db,
        lesson_id,
        [_check_item(vpc, "Which is a VPC?", ("a subnet", "a virtual network"), right=1)],
    )

    resp = _check(client, headers, course_id, lesson_id, 0, 0)
    record = client.get(f"/v1/learning-record/concepts/{vpc}", headers=headers)

    assert resp.status_code == 200, resp.text
    assert record.status_code == 200, record.text
    assert "Which is a VPC?" in json.dumps(record.json())
    assert "a subnet" in json.dumps(record.json())
    assert _count(db, "SELECT count(*) FROM study_attempts WHERE qtype = %s", (ANSWER_QTYPE,)) == 1


def test_a_right_answer_on_a_new_concept_raises_it_to_learning(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _set_content(db, lesson_id, [_check_item(vpc, right=1)])

    resp = _check(client, headers, course_id, lesson_id, 0, 1)

    assert resp.json()["state"] == "learning"


def test_a_right_answer_raises_to_known_when_the_score_says_known(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    vpc = _concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _seed_mastery(db, uid, vpc, 0.99)
    _set_content(db, lesson_id, [_check_item(vpc, right=1)])

    resp = _check(client, headers, course_id, lesson_id, 0, 1)

    assert resp.json()["state"] == "known"


def test_a_right_answer_stays_learning_when_a_mark_of_the_person_holds(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    vpc = _concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _mark(client, headers, vpc, "learning")
    _seed_mastery(db, uid, vpc, 0.99)
    _set_content(db, lesson_id, [_check_item(vpc, right=1)])

    resp = _check(client, headers, course_id, lesson_id, 0, 1)

    assert resp.json()["state"] == "learning"


def test_a_wrong_answer_on_a_known_concept_keeps_known_and_opens_the_lower_question(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _mark(client, headers, vpc, "known")
    _set_content(db, lesson_id, [_check_item(vpc, "Which is a VPC?", ("a subnet", "a vpc"), 1)])

    resp = _check(client, headers, course_id, lesson_id, 0, 0)

    assert resp.json()["correct"] is False
    assert resp.json()["state"] == "known"
    questions = client.get("/v1/learning-record/questions", headers=headers).json()
    assert [(q["concept_id"], q["kind"]) for q in questions] == [(vpc, "course")]
    assert "a subnet" in json.dumps([questions[0]["answer"], questions[0]["detail"]])

    lower = client.post(
        f"/v1/learning-record/questions/{questions[0]['id']}/answer",
        json={"lower": True},
        headers=headers,
    )
    assert lower.json()["state"] == "learning"


def test_the_same_answer_again_answers_the_same_and_writes_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _set_content(db, lesson_id, [_check_item(vpc, right=1)])
    first = _check(client, headers, course_id, lesson_id, 0, 1)

    again = _check(client, headers, course_id, lesson_id, 0, 1)

    assert again.status_code == 200, again.text
    assert again.json()["correct"] is True
    assert again.json()["right_index"] == first.json()["right_index"]
    assert _count(db, "SELECT count(*) FROM course_lesson_answer") == 1
    assert _count(db, "SELECT count(*) FROM study_attempts WHERE qtype = %s", (ANSWER_QTYPE,)) == 1


def test_another_choice_for_an_answered_question_is_409_and_writes_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _concept(client, headers, "vpc")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _set_content(db, lesson_id, [_check_item(vpc, right=1)])
    _check(client, headers, course_id, lesson_id, 0, 1)

    other = _check(client, headers, course_id, lesson_id, 0, 0)

    assert other.status_code == 409
    assert other.json()["detail"]["code"] == "already_answered"
    assert _count(db, "SELECT count(*) FROM course_lesson_answer") == 1
    assert _count(db, "SELECT count(*) FROM study_attempts WHERE qtype = %s", (ANSWER_QTYPE,)) == 1


def test_a_lesson_reads_done_after_its_last_answer_and_the_next_lesson_moves_on(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers = bearer_for(db, "ana")
    vpc = _concept(client, headers, "vpc")
    iam = _concept(client, headers, "iam", topic="Cloud")
    course_id, _goal_id, lessons = _started_path(client, db, headers, [vpc, iam])
    first_id, second_id = lessons[0]["id"], lessons[1]["id"]
    _set_content(db, first_id, [_check_item(vpc, right=1)])
    _set_content(db, second_id, [_check_item(iam, right=1)])

    done = _check(client, headers, course_id, first_id, 0, 1)

    assert _lesson(done.json()["path"], first_id)["status"] == "done"
    assert done.json()["path"]["next_lesson_id"] == second_id
    last = _check(client, headers, course_id, second_id, 0, 1)
    assert last.json()["path"]["next_lesson_id"] is None


def test_a_concept_that_became_known_counts_in_the_goal_known_total(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    vpc = _concept(client, headers, "vpc")
    course_id, goal_id, lessons = _started_path(client, db, headers, [vpc])
    lesson_id = lessons[0]["id"]
    _seed_mastery(db, uid, vpc, 0.99)
    _set_content(db, lesson_id, [_check_item(vpc, right=1)])
    track = _count(db, "SELECT track_id FROM track_goal WHERE id = %s", (goal_id,))
    before = client.get(f"/v1/tracks/{track}/goals", headers=headers).json()
    assert [g["known"] for g in before if g["id"] == goal_id] == [0]

    _check(client, headers, course_id, lesson_id, 0, 1)

    after = client.get(f"/v1/tracks/{track}/goals", headers=headers).json()
    assert [g["known"] for g in after if g["id"] == goal_id] == [1]
