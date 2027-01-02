"""Queue the `course.lesson` job of a path lesson when the learner reaches it, and store its reply.

`open_lesson` queues one job for a planned or failed lesson and links it with `set_lesson_job`.
`lesson_output_hook` checks the worker's reply against the full sources of the goal (`check_lesson`),
stores the lesson, and rewrites the course source files from every lesson that has content. A reply
that fails the check raises `LessonError`, so the job fails and the lesson stays failed.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

import psycopg

from kata_core.config import Config, process_config
from kata_core.jobs.queue import Job, enqueue
from kata_core.planning.goals_store import goal_concepts, list_sources
from kata_core.storage.concepts import concept_definition
from kata_core.text_fit import json_bytes, largest_fit
from kata_core.trainer import publish
from kata_core.trainer.course_gaps import gap_inputs
from kata_core.trainer.lesson_bundle import lesson_files
from kata_core.trainer.lesson_content import check_lesson
from kata_core.trainer.lesson_store import (
    Lesson,
    list_lessons,
    set_lesson_job,
    store_lesson_content,
)
from kata_core.trainer.store import Course, get_course, replace_files

LESSON_KIND = "course.lesson"
DESCRIPTION_MAX_CHARS = (
    200  # cut of a concept definition sent to the course.lesson job, as for course.generate
)
OPEN_STATES = ("planned", "failed")
PARAGRAPH_BREAK = "\n\n"


class OutlineNotAccepted(Exception):
    """The outline of the path is not accepted yet, so none of its lessons is opened."""


class NoSources(Exception):
    """The goal of the path has no source, so a lesson has nothing to be checked against."""


class PayloadTooLarge(ValueError):
    """The lesson payload is over `[relay] max_chunk_bytes` even with no source text."""


def open_lesson(
    conn: psycopg.Connection[Any],
    user_id: int,
    course_id: int,
    lesson_id: int,
    cfg: Config,
) -> int | None:
    """Queue the `course.lesson` job of a lesson of `user_id` and return its id.

    None, with nothing queued, when the lesson is generating, ready or done. The course row is
    locked until the caller ends the transaction, so two opens of one lesson queue one job.
    LookupError when the course or lesson is missing or foreign; OutlineNotAccepted while the
    outline is not accepted; NoSources when the goal has no source.
    """
    locked = conn.execute(
        "SELECT 1 FROM course WHERE id = %s AND user_id = %s FOR UPDATE", (course_id, user_id)
    ).fetchone()
    course = get_course(conn, user_id, course_id) if locked is not None else None
    if course is None:
        raise LookupError(f"course {course_id} of user {user_id} not found")
    if course.outline_accepted_at is None:
        raise OutlineNotAccepted(f"the outline of course {course_id} is not accepted")
    lesson = next(
        (item for item in list_lessons(conn, user_id, course_id) or [] if item.id == lesson_id),
        None,
    )
    if lesson is None:
        raise LookupError(f"lesson {lesson_id} of course {course_id} not found")
    if lesson.status not in OPEN_STATES:
        # A written lesson whose publish failed is the retry: opening it queues the publish again.
        if course.publish_state == "failed" and lesson.content is not None and publish.enabled(cfg):
            publish.queue(conn, user_id, course.id)
        return None
    payload = _payload(conn, user_id, course, lesson, cfg)
    job_id = enqueue(conn, user_id, payload, kind=LESSON_KIND)
    set_lesson_job(conn, user_id, lesson_id, job_id)
    return job_id


def lesson_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Check the reply of a `course.lesson` job, store it on its lesson, and rewrite the course files.

    Raises LessonError (a ValueError) when the reply fails the check: nothing is stored.
    """
    row = conn.execute(
        "SELECT l.id, l.course_id, l.concept_ids, c.goal_id FROM course_lesson AS l "
        "JOIN course AS c ON c.id = l.course_id WHERE l.job_id = %s AND c.user_id = %s",
        (job.id, job.user_id),
    ).fetchone()
    if row is None:
        raise LookupError(f"no lesson of user {job.user_id} has job {job.id}")
    lesson_id, course_id, concept_ids, goal_id = row
    sources = list_sources(conn, job.user_id, int(goal_id)) if goal_id is not None else []
    content = check_lesson(
        output,
        [str(int(concept)) for concept in concept_ids],
        {str(source.id): (source.label, source.body) for source in sources},
    )
    store_lesson_content(conn, job.user_id, int(lesson_id), content)
    course = get_course(conn, job.user_id, int(course_id))
    if course is None:
        raise LookupError(f"course {course_id} of user {job.user_id} not found")
    write_course_files(conn, job.user_id, course, process_config())


def write_course_files(
    conn: psycopg.Connection[Any],
    user_id: int,
    course: Course,
    cfg: Config,
) -> None:
    """Rewrite the source files of `course` from its lessons with content, and queue its publish when learn is on.

    The files follow the outline order and titles. Nothing is written when no lesson has content.
    Runs in the caller's transaction, so the files and the `queued` publish mark commit together.
    """
    lessons = [
        (lesson.id, lesson.title, lesson.content)
        for lesson in list_lessons(conn, user_id, course.id) or []
        if lesson.content is not None
    ]
    if not lessons:
        return
    replace_files(conn, user_id, course.id, lesson_files(course.title, lessons))
    if publish.enabled(cfg):
        publish.queue(conn, user_id, course.id)


def _payload(
    conn: psycopg.Connection[Any],
    user_id: int,
    course: Course,
    lesson: Lesson,
    cfg: Config,
) -> str:
    """The job payload of `lesson`: its concepts and the sources of the goal, within `[relay] max_chunk_bytes`.

    Each source keeps the same number of leading characters of its text, in which the paragraphs that
    name a concept of the lesson come first. The largest count whose payload fits is used.
    """
    sources = list_sources(conn, user_id, course.goal_id) if course.goal_id is not None else []
    if not sources:
        raise NoSources(f"the goal of course {course.id} has no source")
    states, _, labels = gap_inputs(conn, user_id, cfg)
    # A concept deleted or detached from the goal since planning is no longer visible: left out.
    goal_ids = (
        {concept.concept_id for concept in goal_concepts(conn, user_id, course.goal_id)}
        if course.goal_id is not None
        else set()
    )
    visible_ids = [
        concept_id
        for concept_id in lesson.concept_ids
        if concept_id in goal_ids and str(concept_id) in labels
    ]
    concepts: list[dict[str, str]] = []
    for concept_id in visible_ids:
        key = str(concept_id)
        item = {"id": key, "label": labels[key], "state": states[key]}
        definition = concept_definition(conn, concept_id)[:DESCRIPTION_MAX_CHARS]
        if definition:
            item["description"] = definition
        concepts.append(item)
    names = [labels[str(concept_id)] for concept_id in visible_ids]
    texts = [_named_first(source.body, names) for source in sources]
    budget = int(cfg.get("relay", "max_chunk_bytes"))

    def payload_with(cap: int) -> str:
        return json.dumps(
            {
                "course_title": course.title,
                "lesson_title": lesson.title,
                "concepts": concepts,
                "sources": [
                    {"id": str(source.id), "label": source.label, "text": text[:cap]}
                    for source, text in zip(sources, texts, strict=True)
                ],
            },
            ensure_ascii=False,
        )

    cap = largest_fit(
        max(len(text) for text in texts), lambda n: json_bytes(payload_with(n)) <= budget
    )
    payload = payload_with(cap)
    if json_bytes(payload) > budget:
        raise PayloadTooLarge(f"lesson {lesson.id} payload is over {budget} json bytes")
    return payload


def _named_first(body: str, names: Sequence[str]) -> str:
    """The paragraphs of `body` that name one of `names`, in text order, then the others in text order."""
    folded = [name.casefold() for name in names if name.strip()]
    paragraphs = [part for part in body.split(PARAGRAPH_BREAK) if part.strip()]
    named = [part for part in paragraphs if any(name in part.casefold() for name in folded)]
    others = [part for part in paragraphs if not any(name in part.casefold() for name in folded)]
    return PARAGRAPH_BREAK.join(named + others)
