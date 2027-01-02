"""Path courses and their lessons (migration 0045). Every query filters by user_id.

A course or lesson that belongs to another user reads as None and writes as False, as in
trainer.store. A lesson's status is derived from its content, its answers and its job; it is
not stored.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from kata_core.trainer.outline import OutlineLesson
from kata_core.trainer.store import _COLUMNS, Course, _course, _owned

# Lesson states that pin a lesson: its concepts and its presence are fixed once it started.
# A planned or failed lesson is the only kind a new outline may remove.
STARTED_STATUSES = ("generating", "ready", "done")


class LessonStarted(Exception):
    """A generating, ready or done lesson is missing from the outline or has other concepts."""


@dataclass(frozen=True)
class LessonAnswer:
    question_index: int
    choice: int
    correct: bool


@dataclass(frozen=True)
class Lesson:
    id: int
    position: int
    title: str
    concept_ids: list[int]
    content: dict[str, Any] | None
    answers: list[LessonAnswer]
    status: str  # planned, generating, failed, ready or done
    error: str | None  # the error code of the job output, for a failed lesson


@dataclass(frozen=True)
class LessonEntry:
    """One lesson of a new outline; `lesson_id` None adds a lesson."""

    lesson_id: int | None
    title: str
    concept_ids: tuple[int, ...]


@dataclass(frozen=True)
class NextLesson:
    course_id: int
    lesson_id: int
    title: str
    goal_name: str


def _ints(values: Iterable[int | str]) -> list[int]:
    return [int(value) for value in values]


def _status(content: dict[str, Any] | None, job_status: str | None, answered: set[int]) -> str:
    if content is not None:
        check = content.get("check") or []
        if all(index in answered for index in range(len(check))):
            return "done"
        return "ready"
    if job_status in ("queued", "leased"):
        return "generating"
    if job_status in ("done", "failed"):
        return "failed"
    return "planned"


def _error_code(output: Any) -> str | None:
    if isinstance(output, dict) and output.get("error") is not None:
        return str(output["error"])
    return None


_LESSON_ROWS = (
    "SELECT l.id, l.position, l.title, l.concept_ids, l.content, j.status, j.output "
    "FROM course_lesson l LEFT JOIN jobs j ON j.id = l.job_id "
    "WHERE l.course_id = %s ORDER BY l.position"
)
_ANSWER_ROWS = (
    "SELECT a.lesson_id, a.question_index, a.choice, a.correct FROM course_lesson_answer a "
    "JOIN course_lesson l ON l.id = a.lesson_id WHERE l.course_id = %s "
    "ORDER BY a.lesson_id, a.question_index"
)


def _lessons(conn: psycopg.Connection[Any], course_id: int) -> list[Lesson]:
    """The lessons of one course in position order. The caller has checked the ownership."""
    answers: dict[int, list[LessonAnswer]] = {}
    for lesson_id, question_index, choice, correct in conn.execute(_ANSWER_ROWS, (course_id,)):
        answers.setdefault(int(lesson_id), []).append(
            LessonAnswer(int(question_index), int(choice), bool(correct))
        )
    lessons: list[Lesson] = []
    for lesson_id, position, title, concept_ids, content, job_status, output in conn.execute(
        _LESSON_ROWS, (course_id,)
    ):
        lesson_answers = answers.get(int(lesson_id), [])
        status = _status(content, job_status, {answer.question_index for answer in lesson_answers})
        lessons.append(
            Lesson(
                id=int(lesson_id),
                position=int(position),
                title=str(title),
                concept_ids=_ints(concept_ids),
                content=content,
                answers=lesson_answers,
                status=status,
                error=_error_code(output) if status == "failed" else None,
            )
        )
    return lessons


def make_path(
    conn: psycopg.Connection[Any],
    user_id: int,
    course_id: int,
    goal_id: int,
    lessons: Sequence[OutlineLesson],
) -> bool:
    """Turn a course of `user_id` into the path of `goal_id`, with `lessons` in order.

    Sets kind `path`, the goal, status `ready`, and one course_lesson row per outline lesson.
    False, with nothing written, when the course is missing or foreign.
    """
    with conn.transaction():
        if not _owned(conn, user_id, course_id):
            return False
        conn.execute(
            "UPDATE course SET kind = 'path', goal_id = %s, status = 'ready', updated_at = now() "
            "WHERE id = %s",
            (goal_id, course_id),
        )
        for position, lesson in enumerate(lessons):
            conn.execute(
                "INSERT INTO course_lesson (course_id, position, title, concept_ids) "
                "VALUES (%s, %s, %s, %s::bigint[])",
                (course_id, position, lesson.title, _ints(lesson.concept_ids)),
            )
    return True


def path_of_goal(conn: psycopg.Connection[Any], user_id: int, goal_id: int) -> Course | None:
    """The path course of `goal_id` for `user_id`, or None when the goal has none."""
    row = conn.execute(
        f"SELECT {_COLUMNS} FROM course WHERE user_id = %s AND kind = 'path' AND goal_id = %s",
        (user_id, goal_id),
    ).fetchone()
    return None if row is None else _course(row)


def list_lessons(
    conn: psycopg.Connection[Any], user_id: int, course_id: int
) -> list[Lesson] | None:
    """The lessons of a course of `user_id` in position order; None when it is missing or foreign."""
    if not _owned(conn, user_id, course_id):
        return None
    return _lessons(conn, course_id)


def replace_outline(
    conn: psycopg.Connection[Any],
    user_id: int,
    course_id: int,
    lessons: Sequence[LessonEntry],
) -> bool:
    """Write a new outline of a course of `user_id`: titles, positions, added and removed lessons.

    Planned and failed lessons may be removed. A generating, ready or done lesson must stay in
    the list with the same concept ids, else LessonStarted is raised and nothing is written.
    A `lesson_id` that is not a lesson of the course raises ValueError. Sets the course concept
    ids to those of all lessons in order, each once. False, with nothing written, when the course
    is missing or foreign.
    """
    with conn.transaction():
        if not _owned(conn, user_id, course_id):
            return False
        current = {lesson.id: lesson for lesson in _lessons(conn, course_id)}
        wanted = {entry.lesson_id: entry for entry in lessons if entry.lesson_id is not None}
        unknown = sorted(set(wanted) - set(current))
        if unknown:
            raise ValueError(f"lesson ids {unknown} are not lessons of course {course_id}")
        for lesson in current.values():
            if lesson.status not in STARTED_STATUSES:
                continue
            entry = wanted.get(lesson.id)
            if entry is None or set(entry.concept_ids) != set(lesson.concept_ids):
                raise LessonStarted(
                    f"lesson {lesson.id} is {lesson.status}: it cannot be removed or change concepts"
                )
        for lesson_id in set(current) - set(wanted):
            conn.execute("DELETE FROM course_lesson WHERE id = %s", (lesson_id,))
        for position, entry in enumerate(lessons):
            if entry.lesson_id is None:
                conn.execute(
                    "INSERT INTO course_lesson (course_id, position, title, concept_ids) "
                    "VALUES (%s, %s, %s, %s::bigint[])",
                    (course_id, position, entry.title, _ints(entry.concept_ids)),
                )
            else:
                conn.execute(
                    "UPDATE course_lesson SET position = %s, title = %s, "
                    "concept_ids = %s::bigint[], updated_at = now() WHERE id = %s",
                    (position, entry.title, _ints(entry.concept_ids), entry.lesson_id),
                )
        concept_ids: list[int] = []
        for entry in lessons:
            for concept_id in entry.concept_ids:
                if concept_id not in concept_ids:
                    concept_ids.append(int(concept_id))
        conn.execute(
            "UPDATE course SET concept_ids = %s::bigint[], updated_at = now() WHERE id = %s",
            (concept_ids, course_id),
        )
    return True


def accept_outline(conn: psycopg.Connection[Any], user_id: int, course_id: int) -> bool:
    """Set `outline_accepted_at` of a course of `user_id`; a later call keeps the first time.

    False when the course is missing or foreign.
    """
    cur = conn.execute(
        "UPDATE course SET outline_accepted_at = COALESCE(outline_accepted_at, now()), "
        "updated_at = now() WHERE id = %s AND user_id = %s",
        (course_id, user_id),
    )
    return cur.rowcount == 1


def set_lesson_job(
    conn: psycopg.Connection[Any], user_id: int, lesson_id: int, job_id: int
) -> bool:
    """Set the job of a lesson of `user_id` and its `reached_at` (kept when already set).

    False when the lesson is missing or foreign.
    """
    cur = conn.execute(
        "UPDATE course_lesson AS l SET job_id = %s, reached_at = COALESCE(l.reached_at, now()), "
        "updated_at = now() FROM course AS c "
        "WHERE l.id = %s AND c.id = l.course_id AND c.user_id = %s",
        (job_id, lesson_id, user_id),
    )
    return cur.rowcount == 1


def store_lesson_content(
    conn: psycopg.Connection[Any],
    user_id: int,
    lesson_id: int,
    content: Mapping[str, Any],
) -> bool:
    """Set the generated content of a lesson of `user_id`. False when the lesson is missing or foreign."""
    cur = conn.execute(
        "UPDATE course_lesson AS l SET content = %s, updated_at = now() FROM course AS c "
        "WHERE l.id = %s AND c.id = l.course_id AND c.user_id = %s",
        (Jsonb(dict(content)), lesson_id, user_id),
    )
    return cur.rowcount == 1


def next_lesson(conn: psycopg.Connection[Any], user_id: int) -> NextLesson | None:
    """The first lesson not done of the oldest accepted unfinished path of `user_id`.

    Only paths whose goal is on an active track count. A path with every lesson done is
    finished and skipped. None when no path qualifies.
    """
    paths = conn.execute(
        "SELECT c.id, g.name FROM course c "
        "JOIN track_goal g ON g.id = c.goal_id JOIN track t ON t.id = g.track_id "
        "WHERE c.user_id = %s AND c.kind = 'path' AND c.outline_accepted_at IS NOT NULL "
        "AND t.user_id = %s AND t.status = 'active' ORDER BY c.id",
        (user_id, user_id),
    ).fetchall()
    for course_id, goal_name in paths:
        open_lessons = [
            lesson for lesson in _lessons(conn, int(course_id)) if lesson.status != "done"
        ]
        if open_lessons:
            first = open_lessons[0]
            return NextLesson(
                course_id=int(course_id),
                lesson_id=first.id,
                title=first.title,
                goal_name=str(goal_name),
            )
    return None
