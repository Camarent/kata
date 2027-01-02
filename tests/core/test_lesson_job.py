"""The course.lesson job of a path lesson: queued when the learner reaches it, checked and stored when it returns.

Runs against a migrated Postgres. The route tests post the reply the way the worker does.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.jobs.queue import Job, get_job
from kata_core.planning.goals_store import add_source, attach_concepts, detach_concept
from kata_core.storage.concepts import create_concept, delete_concept
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.text_fit import json_bytes
from kata_core.trainer import lesson_job, publish
from kata_core.trainer.lesson_job import (
    LESSON_KIND,
    NoSources,
    OutlineNotAccepted,
    lesson_output_hook,
    open_lesson,
)
from kata_core.trainer.lesson_store import (
    accept_outline,
    list_lessons,
    make_path,
    store_lesson_content,
)
from kata_core.trainer.outline import OutlineLesson
from kata_core.trainer.store import create_course, get_course, read_files
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

QUOTE = "A fraction names a part of a whole number."
SOURCE_BODY = f"Intro about the class.\n\n{QUOTE}\n\nA last paragraph on other matters."


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _with_section(cfg: Config, section: str, **values: Any) -> Config:
    sections = {name: dict(items) for name, items in cfg.sections.items()}
    sections[section] = {**cfg.sections[section], **values}
    return Config(sections=sections)


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _goal(conn: psycopg.Connection[Any], user_id: int, name: str) -> int:
    track = conn.execute(
        "INSERT INTO track (user_id, name, deadline, status) VALUES (%s, %s, '2030-01-01', 'active') "
        "RETURNING id",
        (user_id, f"track {name}"),
    ).fetchone()
    assert track is not None
    goal = conn.execute(
        "INSERT INTO track_goal (track_id, name) VALUES (%s, %s) RETURNING id",
        (int(track[0]), name),
    ).fetchone()
    assert goal is not None
    return int(goal[0])


def _concept(conn: psycopg.Connection[Any], label: str) -> int:
    category = ensure_category(conn, "Maths")
    topic = ensure_topic(conn, category, "Fractions", owner_user_id=None)
    return create_concept(conn, topic, label, None)


def _source(
    conn: psycopg.Connection[Any], user_id: int, goal_id: int, label: str, body: str
) -> int:
    source = add_source(conn, user_id, goal_id, "text", label, body)
    assert source is not None
    return source.id


def _path(
    conn: psycopg.Connection[Any],
    user_id: int,
    goal_id: int,
    lessons: list[tuple[str, tuple[str, ...]]],
    accepted: bool = True,
) -> int:
    """A path course for `goal_id` with one lesson per (title, concept ids) pair."""
    course = create_course(conn, user_id, f"path of goal {goal_id}", [])
    outline = [OutlineLesson(title=title, concept_ids=ids) for title, ids in lessons]
    assert make_path(conn, user_id, course.id, goal_id, outline)
    source = conn.execute(
        "SELECT id FROM track_goal_source WHERE goal_id = %s ORDER BY id LIMIT 1", (goal_id,)
    ).fetchone()
    if source is not None:
        concept_ids = [int(cid) for _, ids in lessons for cid in ids]
        assert attach_concepts(conn, user_id, goal_id, int(source[0]), concept_ids)
    if accepted:
        assert accept_outline(conn, user_id, course.id)
    return course.id


def _lesson_ids(conn: psycopg.Connection[Any], course_id: int) -> list[int]:
    rows = conn.execute(
        "SELECT id FROM course_lesson WHERE course_id = %s ORDER BY position", (course_id,)
    ).fetchall()
    return [int(row[0]) for row in rows]


def _lesson(conn: psycopg.Connection[Any], user_id: int, course_id: int, lesson_id: int) -> Any:
    lessons = list_lessons(conn, user_id, course_id) or []
    return next(lesson for lesson in lessons if lesson.id == lesson_id)


def _lesson_job_count(conn: psycopg.Connection[Any], user_id: int) -> int:
    row = conn.execute(
        "SELECT count(*) FROM jobs WHERE user_id = %s AND kind = %s", (user_id, LESSON_KIND)
    ).fetchone()
    assert row is not None
    return int(row[0])


def _reply(
    source_id: int, concept_id: int, explanation: str = "A fraction is a part."
) -> dict[str, Any]:
    """A reply that passes the check: one quote from `source_id`, one card, one check question."""
    return {
        "explanation": explanation,
        "example": "Half of a pizza.",
        "quotes": [{"source_id": str(source_id), "text": QUOTE}],
        "practice": [
            {"type": "card", "prompt": "What is a fraction?", "back": "A part of a whole."}
        ],
        "check": [
            {
                "concept_id": str(concept_id),
                "question": "Which one is a fraction?",
                "choices": ["1/2", "2"],
                "answer_index": 0,
            }
        ],
    }


def _job(conn: psycopg.Connection[Any], user_id: int, job_id: int) -> Job:
    job = get_job(conn, job_id, user_id)
    assert job is not None
    return job


# --- C1: open_lesson queues one job for a planned or failed lesson ---------------------------


def test_open_queues_one_job_for_a_planned_lesson_and_links_it(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]

    job_id = open_lesson(conn, user, course_id, lesson_id, cfg)

    assert job_id is not None
    assert _job(conn, user, job_id).kind == LESSON_KIND
    assert _lesson(conn, user, course_id, lesson_id).status == "generating"


def test_second_open_of_a_generating_lesson_queues_nothing(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    assert open_lesson(conn, user, course_id, lesson_id, cfg) is not None

    assert open_lesson(conn, user, course_id, lesson_id, cfg) is None
    assert _lesson_job_count(conn, user) == 1


@pytest.mark.parametrize(
    ("check_questions", "status"),
    [(1, "ready"), (0, "done")],
    ids=["ready", "done"],
)
def test_open_of_a_ready_or_done_lesson_queues_nothing(
    conn: psycopg.Connection[Any], cfg: Config, check_questions: int, status: str
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    content = {"check": [{"q": "what?"} for _ in range(check_questions)]}
    assert store_lesson_content(conn, user, lesson_id, content)
    assert _lesson(conn, user, course_id, lesson_id).status == status

    assert open_lesson(conn, user, course_id, lesson_id, cfg) is None
    assert _lesson_job_count(conn, user) == 0


def test_open_skips_a_concept_deleted_after_planning(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    _source(conn, user, goal, "Notes", SOURCE_BODY)
    kept = _concept(conn, "Fraction")
    category = ensure_category(conn, "Maths")
    own_topic = ensure_topic(conn, category, "Own", owner_user_id=user)
    gone = create_concept(conn, own_topic, "Ratio", user)
    course_id = _path(conn, user, goal, [("Parts", (str(kept), str(gone)))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    delete_concept(conn, user, gone)

    job_id = open_lesson(conn, user, course_id, lesson_id, cfg)

    assert job_id is not None
    payload = json.loads(_job(conn, user, job_id).payload)
    assert [item["id"] for item in payload["concepts"]] == [str(kept)]
    assert _lesson(conn, user, course_id, lesson_id).status == "generating"


def test_open_skips_a_concept_detached_from_the_goal_after_planning(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    source_id = _source(conn, user, goal, "Notes", SOURCE_BODY)
    kept = _concept(conn, "Fraction")
    gone = _concept(conn, "Ratio")
    assert attach_concepts(conn, user, goal, source_id, [kept, gone])
    course_id = _path(conn, user, goal, [("Parts", (str(kept), str(gone)))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    assert detach_concept(conn, user, goal, gone)

    job_id = open_lesson(conn, user, course_id, lesson_id, cfg)

    assert job_id is not None
    payload = json.loads(_job(conn, user, job_id).payload)
    assert [item["id"] for item in payload["concepts"]] == [str(kept)]
    assert _lesson(conn, user, course_id, lesson_id).status == "generating"


def test_open_refuses_a_path_whose_outline_is_not_accepted(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))], accepted=False)
    lesson_id = _lesson_ids(conn, course_id)[0]

    with pytest.raises(OutlineNotAccepted):
        open_lesson(conn, user, course_id, lesson_id, cfg)
    assert _lesson_job_count(conn, user) == 0


# --- C2: only the opened lesson gets a job ---------------------------------------------------


def test_open_gives_a_job_to_the_opened_lesson_only(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),)), ("Halves", (str(concept),))])
    first, second = _lesson_ids(conn, course_id)

    assert open_lesson(conn, user, course_id, second, cfg) is not None

    assert _lesson(conn, user, course_id, first).status == "planned"
    assert _lesson(conn, user, course_id, second).status == "generating"
    assert _lesson_job_count(conn, user) == 1


# --- C3: the payload holds the lesson concepts and the goal sources, within the relay budget --


def test_payload_carries_the_lesson_concepts_and_the_goal_sources(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    source = _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]

    job_id = open_lesson(conn, user, course_id, lesson_id, cfg)
    assert job_id is not None
    payload = json.loads(_job(conn, user, job_id).payload)

    assert payload["course_title"] == get_course(conn, user, course_id).title
    assert payload["lesson_title"] == "Parts"
    assert payload["concepts"] == [{"id": str(concept), "label": "Fraction", "state": "new"}]
    # The paragraph that names the concept comes first; the rest keep their text order.
    text = f"{QUOTE}\n\nIntro about the class.\n\nA last paragraph on other matters."
    assert payload["sources"] == [{"id": str(source), "label": "Notes", "text": text}]


def test_payload_fits_the_relay_budget_and_names_the_concept_first(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    budget = 2000
    small = _with_section(cfg, "relay", max_chunk_bytes=budget)
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    long_body = (
        "Filler paragraph about nothing in particular.\n\n" * 400 + f"{QUOTE} Fraction again."
    )
    _source(conn, user, goal, "Long notes", long_body)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]

    job_id = open_lesson(conn, user, course_id, lesson_id, small)
    assert job_id is not None
    raw = _job(conn, user, job_id).payload

    assert json_bytes(raw) <= budget
    text = json.loads(raw)["sources"][0]["text"]
    assert text.startswith(f"{QUOTE} Fraction again.")


def test_payload_takes_the_named_paragraph_of_each_of_two_sources(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    budget = 3000
    small = _with_section(cfg, "relay", max_chunk_bytes=budget)
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    filler = "Filler paragraph about nothing in particular.\n\n" * 200
    _source(conn, user, goal, "First", filler + "The fraction of one half.")
    _source(conn, user, goal, "Second", filler + "Another fraction example.")
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]

    job_id = open_lesson(conn, user, course_id, lesson_id, small)
    assert job_id is not None
    raw = _job(conn, user, job_id).payload
    texts = {source["label"]: source["text"] for source in json.loads(raw)["sources"]}

    assert json_bytes(raw) <= budget
    assert texts["First"].startswith("The fraction of one half.")
    assert texts["Second"].startswith("Another fraction example.")


# --- C4: no source on the goal, nothing queued ---------------------------------------------


def test_open_with_a_goal_that_has_no_source_raises_and_queues_nothing(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]

    with pytest.raises(NoSources):
        open_lesson(conn, user, course_id, lesson_id, cfg)
    assert _lesson_job_count(conn, user) == 0


# --- C5: the hook checks the reply, stores it and rewrites the files ------------------------


def test_hook_stores_the_lesson_and_keeps_the_earlier_one_in_the_files(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    source = _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),)), ("Halves", (str(concept),))])
    first, second = _lesson_ids(conn, course_id)
    first_job = open_lesson(conn, user, course_id, first, cfg)
    second_job = open_lesson(conn, user, course_id, second, cfg)
    assert first_job is not None and second_job is not None

    lesson_output_hook(
        conn, _job(conn, user, first_job), _reply(source, concept, "Explains parts.")
    )
    files = read_files(conn, user, course_id) or {}
    assert "Explains parts." in "\n".join(files.values())

    lesson_output_hook(
        conn, _job(conn, user, second_job), _reply(source, concept, "Explains halves.")
    )
    files = read_files(conn, user, course_id) or {}
    joined = "\n".join(files.values())
    assert "Explains parts." in joined
    assert "Explains halves." in joined
    assert "Which one is a fraction?" not in joined
    assert _lesson(conn, user, course_id, second).status == "ready"


@pytest.mark.parametrize("learn_on", [True, False], ids=["learn on", "learn off"])
def test_hook_queues_course_publish_only_when_learn_is_on(
    conn: psycopg.Connection[Any],
    cfg: Config,
    monkeypatch: pytest.MonkeyPatch,
    learn_on: bool,
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    source = _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    job_id = open_lesson(conn, user, course_id, lesson_id, cfg)
    assert job_id is not None
    base_url = "https://learn.test" if learn_on else ""
    learn_cfg = _with_section(cfg, "learn_api", base_url=base_url)
    monkeypatch.setattr(lesson_job, "process_config", lambda: learn_cfg)

    lesson_output_hook(conn, _job(conn, user, job_id), _reply(source, concept))

    row = conn.execute(
        "SELECT count(*) FROM jobs WHERE user_id = %s AND kind = %s",
        (user, publish.KIND),
    ).fetchone()
    assert row is not None
    assert int(row[0]) == (1 if learn_on else 0)


def test_hook_marks_the_course_queued_with_its_publish_job(
    conn: psycopg.Connection[Any],
    cfg: Config,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    source = _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    job_id = open_lesson(conn, user, course_id, lesson_id, cfg)
    assert job_id is not None
    conn.execute(
        "UPDATE course SET publish_state = 'failed', error = 'old error' WHERE id = %s",
        (course_id,),
    )
    learn_cfg = _with_section(cfg, "learn_api", base_url="https://learn.test")
    monkeypatch.setattr(lesson_job, "process_config", lambda: learn_cfg)

    lesson_output_hook(conn, _job(conn, user, job_id), _reply(source, concept))

    course = get_course(conn, user, course_id)
    assert course is not None
    assert (course.publish_state, course.error) == ("queued", None)


def test_open_of_a_written_lesson_queues_the_publish_again_when_it_failed(
    conn: psycopg.Connection[Any],
    cfg: Config,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    source = _source(conn, user, goal, "Notes", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    job_id = open_lesson(conn, user, course_id, lesson_id, cfg)
    assert job_id is not None
    learn_off = _with_section(cfg, "learn_api", base_url="")
    monkeypatch.setattr(lesson_job, "process_config", lambda: learn_off)
    lesson_output_hook(conn, _job(conn, user, job_id), _reply(source, concept))
    conn.execute(
        "UPDATE course SET publish_state = 'failed', error = 'upstream down' WHERE id = %s",
        (course_id,),
    )
    learn_cfg = _with_section(cfg, "learn_api", base_url="https://learn.test")

    assert open_lesson(conn, user, course_id, lesson_id, learn_cfg) is None

    assert _publish_job_count(conn, user) == 1
    course = get_course(conn, user, course_id)
    assert course is not None
    assert course.publish_state == "queued"


def _publish_job_count(conn: psycopg.Connection[Any], user_id: int) -> int:
    row = conn.execute(
        "SELECT count(*) FROM jobs WHERE user_id = %s AND kind = %s", (user_id, publish.KIND)
    ).fetchone()
    assert row is not None
    return int(row[0])


# --- C6: a reply that fails the check fails the job; the lesson opens again -----------------


def test_reply_that_fails_the_check_fails_the_job_and_the_lesson_opens_again(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = bearer_for(db, "ana")
    user = client.get("/auth/me", headers=headers).json()["user_id"]
    with db.connect() as conn:
        goal = _goal(conn, user, "Fractions")
        _source(conn, user, goal, "Notes", SOURCE_BODY)
        concept = _concept(conn, "Fraction")
        course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
        lesson_id = _lesson_ids(conn, course_id)[0]
        first = open_lesson(conn, user, course_id, lesson_id, cfg)
    assert first is not None

    leased = client.get("/jobs/next", params={"kind": LESSON_KIND}, headers=headers)
    assert leased.status_code == 200
    assert leased.json()["id"] == first
    # No example and no quote: the check rejects the reply.
    posted = client.post(
        f"/jobs/{first}/output", json={"output": {"explanation": "no quotes"}}, headers=headers
    )
    assert posted.status_code == 422
    # The check names the field it rejects; any other 422 (a missing key, say) would not.
    assert "must be non-empty text" in posted.json()["detail"]

    with db.connect() as conn:
        lesson = _lesson(conn, user, course_id, lesson_id)
        assert lesson.status == "failed"
        assert lesson.content is None
        assert read_files(conn, user, course_id) == {}
        second = open_lesson(conn, user, course_id, lesson_id, cfg)
    assert second is not None
    assert second != first


# --- C7: a source removed while the job ran gives no quote ----------------------------------


def test_quote_from_a_source_removed_while_the_job_ran_is_dropped(
    conn: psycopg.Connection[Any], cfg: Config
) -> None:
    user = _user(conn, "ana")
    goal = _goal(conn, user, "Fractions")
    kept = _source(conn, user, goal, "Kept", SOURCE_BODY)
    removed = _source(conn, user, goal, "Removed", SOURCE_BODY)
    concept = _concept(conn, "Fraction")
    course_id = _path(conn, user, goal, [("Parts", (str(concept),))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    job_id = open_lesson(conn, user, course_id, lesson_id, cfg)
    assert job_id is not None
    conn.execute("DELETE FROM track_goal_source WHERE id = %s", (removed,))
    reply = _reply(kept, concept)
    reply["quotes"].append({"source_id": str(removed), "text": QUOTE})

    lesson_output_hook(conn, _job(conn, user, job_id), reply)

    lesson = _lesson(conn, user, course_id, lesson_id)
    assert lesson.content is not None
    assert [quote["source_id"] for quote in lesson.content["quotes"]] == [str(kept)]
