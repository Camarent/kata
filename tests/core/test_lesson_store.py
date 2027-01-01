"""Path courses, lesson outlines, lesson state and the next lesson, against a migrated Postgres.

Every query filters by user_id: a foreign course or lesson reads as None and writes as False.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from psycopg.types.json import Jsonb

from kata_core.trainer.lesson_store import (
    LessonEntry,
    LessonStarted,
    accept_outline,
    list_lessons,
    make_path,
    next_lesson,
    path_of_goal,
    replace_outline,
    set_lesson_job,
    store_lesson_content,
)
from kata_core.jobs.queue import Job
from kata_core.trainer.job_kinds import COURSE_LESSON_KIND, lesson_output_hook
from kata_core.trainer.outline import OutlineLesson
from kata_core.trainer.store import create_course, get_course
from support.scratch_db import ScratchDatabase


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _goal(
    conn: psycopg.Connection[Any], user_id: int, name: str, track_status: str = "active"
) -> int:
    track = conn.execute(
        "INSERT INTO track (user_id, name, deadline, status) VALUES (%s, %s, '2030-01-01', %s) "
        "RETURNING id",
        (user_id, f"track {name}", track_status),
    ).fetchone()
    assert track is not None
    goal = conn.execute(
        "INSERT INTO track_goal (track_id, name) VALUES (%s, %s) RETURNING id",
        (int(track[0]), name),
    ).fetchone()
    assert goal is not None
    return int(goal[0])


def _job(
    conn: psycopg.Connection[Any], user_id: int, status: str, output: dict[str, Any] | None = None
) -> int:
    row = conn.execute(
        "INSERT INTO jobs (user_id, payload, status, output) VALUES (%s, '{}', %s, %s) RETURNING id",
        (user_id, status, None if output is None else Jsonb(output)),
    ).fetchone()
    assert row is not None
    return int(row[0])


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
    if accepted:
        assert accept_outline(conn, user_id, course.id)
    return course.id


def _lesson_ids(conn: psycopg.Connection[Any], course_id: int) -> list[int]:
    rows = conn.execute(
        "SELECT id FROM course_lesson WHERE course_id = %s ORDER BY position", (course_id,)
    ).fetchall()
    return [int(row[0]) for row in rows]


def _finish(conn: psycopg.Connection[Any], user_id: int, lesson_id: int) -> None:
    """Give a lesson content with one check question and answer that question."""
    assert store_lesson_content(conn, user_id, lesson_id, {"check": [{"q": "what?"}]})
    conn.execute(
        "INSERT INTO course_lesson_answer (lesson_id, question_index, choice, correct) "
        "VALUES (%s, 0, 1, true)",
        (lesson_id,),
    )


# --- C1: make_path, path_of_goal ---------------------------------------------------------


def test_make_path_turns_own_course_into_ready_path_with_ordered_lessons(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "ada")
    goal = _goal(conn, user, "Bach")
    course = create_course(conn, user, "Bach path", [])

    assert make_path(
        conn,
        user,
        course.id,
        goal,
        [OutlineLesson("Counterpoint", ("1", "2")), OutlineLesson("Fugue", ("3",))],
    )

    path = get_course(conn, user, course.id)
    assert path is not None
    assert (path.kind, path.goal_id, path.status) == ("path", goal, "ready")
    lessons = list_lessons(conn, user, course.id)
    assert lessons is not None
    assert [(lesson.title, lesson.concept_ids) for lesson in lessons] == [
        ("Counterpoint", [1, 2]),
        ("Fugue", [3]),
    ]


def test_make_path_refuses_foreign_course_and_writes_nothing(conn: psycopg.Connection[Any]) -> None:
    owner = _user(conn, "owner")
    other = _user(conn, "other")
    goal = _goal(conn, other, "Theory")
    course = create_course(conn, owner, "owner course", [])

    assert not make_path(conn, other, course.id, goal, [OutlineLesson("Scales", ("1",))])

    untouched = get_course(conn, owner, course.id)
    assert untouched is not None and untouched.kind == "drill"
    assert list_lessons(conn, owner, course.id) == []


def test_path_of_goal_returns_the_path_of_that_goal_or_none(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "ben")
    goal = _goal(conn, user, "Harmony")
    other_goal = _goal(conn, user, "Rhythm")
    course_id = _path(conn, user, goal, [("Chords", ("1",))])

    found = path_of_goal(conn, user, goal)
    assert found is not None and found.id == course_id
    assert path_of_goal(conn, user, other_goal) is None
    assert path_of_goal(conn, _user(conn, "cal"), goal) is None


# --- C2: list_lessons and the status of a lesson ------------------------------------------


def test_list_lessons_returns_lessons_in_position_order_with_fields(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "cy")
    course_id = _path(
        conn, user, _goal(conn, user, "Jazz"), [("Blues", ("4", "5")), ("Swing", ("6",))]
    )

    lessons = list_lessons(conn, user, course_id)

    assert lessons is not None
    assert [lesson.title for lesson in lessons] == ["Blues", "Swing"]
    assert [lesson.position for lesson in lessons] == [0, 1]
    assert lessons[0].concept_ids == [4, 5]
    assert lessons[0].content is None
    assert lessons[0].answers == []
    assert lessons[0].status == "planned"
    assert lessons[0].error is None


def test_list_lessons_refuses_foreign_course(conn: psycopg.Connection[Any]) -> None:
    owner = _user(conn, "dee")
    intruder = _user(conn, "eve")
    course_id = _path(conn, owner, _goal(conn, owner, "Opera"), [("Arias", ("7",))])

    assert list_lessons(conn, intruder, course_id) is None


@pytest.mark.parametrize(
    ("state", "status", "error"),
    [
        pytest.param("planned", "planned", None, id="planned"),
        pytest.param("queued", "generating", None, id="generating-queued"),
        pytest.param("leased", "generating", None, id="generating-leased"),
        pytest.param("failed", "failed", "model_timeout", id="failed-with-code"),
        pytest.param("failed-no-code", "failed", None, id="failed-without-code"),
        pytest.param("ready", "ready", None, id="ready"),
        pytest.param("done", "done", None, id="done"),
    ],
)
def test_list_lessons_status_follows_job_content_and_answers(
    conn: psycopg.Connection[Any], state: str, status: str, error: str | None
) -> None:
    user = _user(conn, "fay")
    course_id = _path(conn, user, _goal(conn, user, f"state {state}"), [("Only", ("8",))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    if state in ("queued", "leased"):
        assert set_lesson_job(conn, user, lesson_id, _job(conn, user, state))
    elif state == "failed":
        assert set_lesson_job(
            conn, user, lesson_id, _job(conn, user, "failed", {"error": "model_timeout"})
        )
    elif state == "failed-no-code":
        assert set_lesson_job(conn, user, lesson_id, _job(conn, user, "done"))
    elif state == "ready":
        assert store_lesson_content(conn, user, lesson_id, {"check": [{"q": "a"}]})
    elif state == "done":
        _finish(conn, user, lesson_id)

    lessons = list_lessons(conn, user, course_id)

    assert lessons is not None
    assert (lessons[0].status, lessons[0].error) == (status, error)


# --- C3: replace_outline -------------------------------------------------------------------


def _started_outline(conn: psycopg.Connection[Any], user: int) -> tuple[int, list[int]]:
    """A path of three planned lessons where the middle one is generating."""
    course_id = _path(
        conn,
        user,
        _goal(conn, user, "Outline"),
        [("A", ("1",)), ("B", ("2", "3")), ("C", ("4",))],
    )
    ids = _lesson_ids(conn, course_id)
    assert set_lesson_job(conn, user, ids[1], _job(conn, user, "queued"))
    return course_id, ids


def test_replace_outline_refuses_foreign_course_and_writes_nothing(
    conn: psycopg.Connection[Any],
) -> None:
    owner = _user(conn, "val")
    intruder = _user(conn, "wil")
    course_id = _path(conn, owner, _goal(conn, owner, "Foreign"), [("A", ("1",))])
    lesson_id = _lesson_ids(conn, course_id)[0]

    assert not replace_outline(conn, intruder, course_id, [LessonEntry(lesson_id, "Hijack", (1,))])

    titles = [lesson.title for lesson in list_lessons(conn, owner, course_id) or []]
    assert titles == ["A"]


def test_replace_outline_refuses_started_lesson_missing_from_list(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "gus")
    course_id, ids = _started_outline(conn, user)

    with pytest.raises(LessonStarted):
        replace_outline(
            conn,
            user,
            course_id,
            [LessonEntry(ids[0], "A2", (1,)), LessonEntry(ids[2], "C2", (4,))],
        )

    titles = [lesson.title for lesson in list_lessons(conn, user, course_id) or []]
    assert titles == ["A", "B", "C"]


def test_replace_outline_refuses_started_lesson_with_other_concepts(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "hal")
    course_id, ids = _started_outline(conn, user)

    with pytest.raises(LessonStarted):
        replace_outline(
            conn,
            user,
            course_id,
            [
                LessonEntry(ids[0], "A2", (1,)),
                LessonEntry(ids[1], "B2", (9,)),
                LessonEntry(ids[2], "C2", (4,)),
            ],
        )

    lessons = list_lessons(conn, user, course_id) or []
    assert [(lesson.title, lesson.concept_ids) for lesson in lessons] == [
        ("A", [1]),
        ("B", [2, 3]),
        ("C", [4]),
    ]


def test_replace_outline_writes_titles_positions_adds_and_removes_planned(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "ida")
    course_id, ids = _started_outline(conn, user)

    assert replace_outline(
        conn,
        user,
        course_id,
        [
            LessonEntry(ids[1], "B2", (2, 3)),
            LessonEntry(ids[0], "A2", (1,)),
            LessonEntry(None, "New", (5,)),
        ],
    )

    lessons = list_lessons(conn, user, course_id) or []
    assert [(lesson.id, lesson.title, lesson.position) for lesson in lessons] == [
        (ids[1], "B2", 0),
        (ids[0], "A2", 1),
        (lessons[2].id, "New", 2),
    ]
    assert lessons[2].id not in ids
    assert ids[2] not in [lesson.id for lesson in lessons]


def test_replace_outline_sets_course_concepts_in_order_once(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "jo")
    course_id, ids = _started_outline(conn, user)

    assert replace_outline(
        conn,
        user,
        course_id,
        [
            LessonEntry(ids[0], "A", (3, 1)),
            LessonEntry(ids[1], "B", (2, 3)),
            LessonEntry(None, "D", (1, 7)),
        ],
    )

    course = get_course(conn, user, course_id)
    assert course is not None
    assert course.concept_ids == [3, 1, 2, 7]


# --- C4: accept_outline --------------------------------------------------------------------


def test_accept_outline_keeps_the_first_acceptance_time(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "kim")
    course_id = _path(conn, user, _goal(conn, user, "Accept"), [("Only", ("1",))], accepted=False)
    intruder = _user(conn, "lex")
    assert not accept_outline(conn, intruder, course_id)
    untouched = get_course(conn, user, course_id)
    assert untouched is not None and untouched.outline_accepted_at is None
    conn.execute(
        "UPDATE course SET outline_accepted_at = '2026-01-01T00:00:00+00' WHERE id = %s",
        (course_id,),
    )

    assert accept_outline(conn, user, course_id)

    course = get_course(conn, user, course_id)
    assert course is not None
    assert str(course.outline_accepted_at).startswith("2026-01-01 00:00:00")


# --- C5: set_lesson_job and store_lesson_content -------------------------------------------


def test_set_lesson_job_keeps_the_first_reached_at(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "lou")
    course_id = _path(conn, user, _goal(conn, user, "Reach"), [("Only", ("1",))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    conn.execute(
        "UPDATE course_lesson SET reached_at = '2026-01-01T00:00:00+00' WHERE id = %s", (lesson_id,)
    )

    intruder = _user(conn, "max")
    assert not set_lesson_job(conn, intruder, lesson_id, _job(conn, intruder, "queued"))

    assert set_lesson_job(conn, user, lesson_id, _job(conn, user, "queued"))

    row = conn.execute(
        "SELECT reached_at FROM course_lesson WHERE id = %s", (lesson_id,)
    ).fetchone()
    assert row is not None and str(row[0]).startswith("2026-01-01 00:00:00")


def test_store_lesson_content_sets_content_and_refuses_foreign(
    conn: psycopg.Connection[Any],
) -> None:
    owner = _user(conn, "mia")
    intruder = _user(conn, "ned")
    course_id = _path(conn, owner, _goal(conn, owner, "Content"), [("Only", ("1",))])
    lesson_id = _lesson_ids(conn, course_id)[0]

    assert not store_lesson_content(conn, intruder, lesson_id, {"body": "x"})
    assert store_lesson_content(conn, owner, lesson_id, {"body": "text", "check": []})

    lessons = list_lessons(conn, owner, course_id) or []
    assert lessons[0].content == {"body": "text", "check": []}


def test_lesson_output_hook_stores_content_on_the_lesson_of_the_job(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "oli")
    course_id = _path(conn, user, _goal(conn, user, "Hook"), [("Only", ("1",))])
    lesson_id = _lesson_ids(conn, course_id)[0]
    job_id = _job(conn, user, "queued")
    assert set_lesson_job(conn, user, lesson_id, job_id)

    job = Job(
        id=job_id,
        user_id=user,
        payload="{}",
        status="queued",
        lease_expires_at=None,
        attempts=0,
        result_topic_id=None,
        kind=COURSE_LESSON_KIND,
        output=None,
    )
    lesson_output_hook(conn, job, {"body": "hooked", "check": []})

    lessons = list_lessons(conn, user, course_id) or []
    assert lessons[0].content == {"body": "hooked", "check": []}


# --- C6: next_lesson -----------------------------------------------------------------------


def test_next_lesson_skips_a_finished_path_for_the_newer_unfinished_one(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "oz")
    old = _path(conn, user, _goal(conn, user, "Old goal"), [("Done one", ("1",))])
    _finish(conn, user, _lesson_ids(conn, old)[0])
    new = _path(conn, user, _goal(conn, user, "New goal"), [("First", ("2",)), ("Second", ("3",))])

    found = next_lesson(conn, user)

    assert found is not None
    assert (found.course_id, found.lesson_id, found.title, found.goal_name) == (
        new,
        _lesson_ids(conn, new)[0],
        "First",
        "New goal",
    )


def test_next_lesson_returns_first_open_lesson_of_oldest_unfinished_path(
    conn: psycopg.Connection[Any],
) -> None:
    user = _user(conn, "pam")
    older = _path(conn, user, _goal(conn, user, "Older"), [("Read", ("1",)), ("Play", ("2",))])
    newer = _path(conn, user, _goal(conn, user, "Newer"), [("Other", ("3",))])
    _finish(conn, user, _lesson_ids(conn, older)[0])

    found = next_lesson(conn, user)

    assert found is not None
    assert (found.course_id, found.lesson_id, found.title) == (
        older,
        _lesson_ids(conn, older)[1],
        "Play",
    )
    assert found.course_id != newer


def test_next_lesson_is_none_when_the_path_is_not_accepted(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "quinn")
    _path(conn, user, _goal(conn, user, "Unaccepted"), [("Only", ("1",))], accepted=False)

    assert next_lesson(conn, user) is None


def test_next_lesson_ignores_another_users_path(conn: psycopg.Connection[Any]) -> None:
    owner = _user(conn, "rae")
    stranger = _user(conn, "sam")
    _path(conn, owner, _goal(conn, owner, "Private"), [("Secret", ("1",))])

    assert next_lesson(conn, stranger) is None


def test_next_lesson_skips_a_path_whose_track_is_not_active(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "tess")
    _path(conn, user, _goal(conn, user, "Paused", track_status="paused"), [("Later", ("1",))])

    assert next_lesson(conn, user) is None
