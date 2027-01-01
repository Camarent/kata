"""Trainer job kinds, found by the job runner through `load_registry`.

`course.generate` has an output hook: it checks the worker's item drafts, stores them as course
files and queues `course.publish` (see `publish.py`) when the learn integration is on.
`course.lesson` has an output hook too: its output is the lesson content of the lesson whose job it is.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

import psycopg

from kata_core.config import process_config
from kata_core.jobs.queue import Job, enqueue
from kata_core.jobs.runner import Handler, OutputHook
from kata_core.journal.store import write_entry
from kata_core.trainer import publish, unpublish
from kata_core.trainer.lesson_store import store_lesson_content
from kata_core.trainer.store import add_files, get_course, set_status

COURSE_GENERATE_KIND = "course.generate"
COURSE_LESSON_KIND = "course.lesson"
COURSE_PUBLISH_KIND = publish.KIND
COURSE_UNPUBLISH_KIND = unpublish.KIND
COURSE_FAILED_KIND = "course.failed"
MAX_PROMPT_CHARS = 2000
MAX_ANSWER_CHARS = 2000
DRAFT_PATH = "drafts/{index:04d}.json"


class DraftError(ValueError):
    """The worker output is not a valid set of item drafts."""


def generate_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Store the drafts of a `course.generate` output and queue `course.publish`; or fail the course."""
    course_id, concept_ids = _generate_payload(job)
    if get_course(conn, job.user_id, course_id) is None:
        raise LookupError(f"course {course_id} of user {job.user_id} not found")
    try:
        drafts = check_drafts(output, concept_ids)
    except DraftError as exc:
        fail_course(conn, job, course_id, str(exc))
        return
    files = {
        DRAFT_PATH.format(index=i): json.dumps(d, sort_keys=True) for i, d in enumerate(drafts)
    }
    add_files(conn, job.user_id, course_id, files)
    # The course is usable once its output is stored; the learn-platform build is tracked by
    # `publish_state` and does not gate the course status.
    set_status(conn, job.user_id, course_id, "ready")
    if not publish.enabled(process_config()):
        return
    enqueue(
        conn,
        job.user_id,
        json.dumps({"course_id": course_id}),
        kind=COURSE_PUBLISH_KIND,
    )


def lesson_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Store the output of a `course.lesson` job as the content of the lesson whose job it is."""
    row = conn.execute(
        "SELECT l.id FROM course_lesson AS l JOIN course AS c ON c.id = l.course_id "
        "WHERE l.job_id = %s AND c.user_id = %s",
        (job.id, job.user_id),
    ).fetchone()
    if row is None:
        raise LookupError(f"no lesson of user {job.user_id} has job {job.id}")
    store_lesson_content(conn, job.user_id, row[0], output)


def fail_course(conn: psycopg.Connection[Any], job: Job, course_id: int, error: str) -> None:
    """Mark the course `failed` with `error` and journal `course.failed`."""
    set_status(conn, job.user_id, course_id, "failed", error)
    write_entry(
        conn,
        job.user_id,
        COURSE_FAILED_KIND,
        {"course_id": course_id, "error": error},
        datetime.now(UTC),
    )


def check_drafts(output: dict[str, Any], concept_ids: set[int]) -> list[dict[str, Any]]:
    """Return the drafts of `output` with only the text fields kept. Raise DraftError on any bad draft."""
    raw = output.get("items")
    if not isinstance(raw, list) or not raw:
        raise DraftError("output has no items list")
    drafts: list[dict[str, Any]] = []
    for index, entry in enumerate(raw):
        if not isinstance(entry, dict):
            raise DraftError(f"item {index} is not an object")
        concept = entry.get("concept_id")
        if type(concept) is not int or concept not in concept_ids:
            raise DraftError(f"item {index}: concept_id is not in the selected set")
        drafts.append(
            {
                "concept_id": concept,
                "prompt": _text(entry, "prompt", index, MAX_PROMPT_CHARS),
                "answer": _text(entry, "answer", index, MAX_ANSWER_CHARS),
            }
        )
    return drafts


def _text(entry: dict[str, Any], field: str, index: int, cap: int) -> str:
    value = entry.get(field)
    if not isinstance(value, str) or not value.strip():
        raise DraftError(f"item {index}: {field} is empty or not text")
    if len(value) > cap:
        raise DraftError(f"item {index}: {field} is over {cap} characters")
    if any(_control(ch) for ch in value):
        raise DraftError(f"item {index}: {field} has a control character")
    return value


def _control(ch: str) -> bool:
    """True for control characters other than newline and tab."""
    return (ord(ch) < 32 and ch not in "\n\t") or ord(ch) == 127


def _generate_payload(job: Job) -> tuple[int, set[int]]:
    """Read `{"course_id": n, "concepts": [{"id": i, "label": s}]}` from the job payload."""
    payload = json.loads(job.payload)
    course_id = payload.get("course_id") if isinstance(payload, dict) else None
    concepts = payload.get("concepts") if isinstance(payload, dict) else None
    if type(course_id) is not int or not isinstance(concepts, list):
        raise ValueError(f"job {job.id}: payload needs course_id and concepts")
    ids = {c["id"] for c in concepts if isinstance(c, dict) and type(c.get("id")) is int}
    return course_id, ids


HANDLERS: dict[str, Handler] = {
    COURSE_PUBLISH_KIND: publish.handle,
    COURSE_UNPUBLISH_KIND: unpublish.handle,
}
OUTPUT_HOOKS: dict[str, OutputHook] = {
    COURSE_GENERATE_KIND: generate_output_hook,
    COURSE_LESSON_KIND: lesson_output_hook,
}
