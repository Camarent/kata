"""Job kind `course.publish`: send the course source to the learn platform, poll its build, mirror it.

The first run (payload `{"course_id": n}`) PUTs the generated files of the course with the owner's
OIDC subject, then queues a poll (payload `{"course_id": n, "poll": 1}`) to run after
`[learn_api] poll_delay_seconds`. Each poll reads the build state and mirrors it to
`course.publish_state` (with the error text), then queues the next poll with the same delay. A poll stops on `ready` or `failed`; after `[learn_api] poll_max_attempts`
polls without a final state the course is marked `failed`. With `[learn_api] base_url` empty
nothing is queued (see `enabled`).
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg

from kata_core.config import Config, load_config
from kata_core.jobs.queue import Job, enqueue
from kata_core.learn.client import SECTION, LearnClient, LearnError
from kata_core.learn.credentials import TokenSource
from kata_core.storage.users import get_sub
from kata_core.trainer.store import get_course, read_files

KIND = "course.publish"
PUBLISH_STATES = frozenset({"queued", "building", "ready", "failed"})
FINAL_STATES = frozenset({"ready", "failed"})
MAX_ERROR_CHARS = 2000


def enabled(cfg: Config) -> bool:
    """True when the learn integration is on: `[learn_api] base_url` is set."""
    return bool(cfg.get(SECTION, "base_url"))


def handle(conn: psycopg.Connection[Any], job: Job) -> None:
    """Handler for `course.publish`: the first run PUTs the source, later runs poll the build."""
    cfg = load_config()
    client = _client(cfg)
    course_id, poll = _payload(job)
    if poll is None:
        _start(conn, job, cfg, client, course_id)
    else:
        _poll(conn, job, cfg, client, course_id, poll)


def _payload(job: Job) -> tuple[int, int | None]:
    """Read `{"course_id": n}` or `{"course_id": n, "poll": k}` (k >= 1) from the job payload."""
    payload = json.loads(job.payload)
    course_id = payload.get("course_id") if isinstance(payload, dict) else None
    poll = payload.get("poll") if isinstance(payload, dict) else None
    if type(course_id) is not int or (poll is not None and (type(poll) is not int or poll < 1)):
        raise ValueError(f"job {job.id}: payload needs an integer course_id and an optional poll")
    return course_id, poll


def _client(cfg: Config) -> LearnClient:
    resource = str(cfg.get(SECTION, "resource"))

    def token_source(client_id: str, scope: str) -> TokenSource:
        return TokenSource(cfg, client_id, scope, resource)

    return LearnClient(cfg, token_source)


def _start(
    conn: psycopg.Connection[Any],
    job: Job,
    cfg: Config,
    client: LearnClient,
    course_id: int,
) -> None:
    """PUT the course source with the owner's subject, then queue the first poll."""
    if get_course(conn, job.user_id, course_id) is None:
        raise LookupError(f"course {course_id} of user {job.user_id} not found")
    owner = get_sub(conn, job.user_id)
    if owner is None:
        _mark(conn, job, course_id, "failed", "publish: the course owner has no OIDC subject")
        return
    files = read_files(conn, job.user_id, course_id) or {}
    try:
        client.put_source(str(course_id), owner, dict(files))
    except LearnError as exc:
        _mark(conn, job, course_id, "failed", _error_text(f"learn: {exc}"))
        return
    _mark(conn, job, course_id, "queued", None)
    _queue_poll(conn, job, cfg, course_id, 1)


def _poll(
    conn: psycopg.Connection[Any],
    job: Job,
    cfg: Config,
    client: LearnClient,
    course_id: int,
    poll: int,
) -> None:
    """Read the build state, mirror it; stop on a final state or when the polls run out."""
    try:
        reply = client.get_build(str(course_id))
    except LearnError as exc:
        _mark(conn, job, course_id, "failed", _error_text(f"learn: {exc}"))
        return
    state = reply.get("state")
    if state not in PUBLISH_STATES:
        _mark(conn, job, course_id, "failed", "learn: build state is not known")
        return
    error = reply.get("error")
    if state in FINAL_STATES:
        text = _error_text(str(error)) if state == "failed" and error else None
        _mark(conn, job, course_id, str(state), text)
        return
    _mark(conn, job, course_id, str(state), None)
    max_attempts = int(cfg.get(SECTION, "poll_max_attempts"))
    if poll >= max_attempts:
        text = f"publish: the learn build did not finish after {max_attempts} polls"
        _mark(conn, job, course_id, "failed", text)
        return
    _queue_poll(conn, job, cfg, course_id, poll + 1)


def _queue_poll(
    conn: psycopg.Connection[Any],
    job: Job,
    cfg: Config,
    course_id: int,
    poll: int,
) -> None:
    """Queue poll `poll` of the course, to run after `[learn_api] poll_delay_seconds`."""
    delay = float(cfg.get(SECTION, "poll_delay_seconds"))
    enqueue(
        conn,
        job.user_id,
        json.dumps({"course_id": course_id, "poll": poll}),
        kind=KIND,
        run_after=datetime.now(UTC) + timedelta(seconds=delay),
    )


def _mark(
    conn: psycopg.Connection[Any],
    job: Job,
    course_id: int,
    state: str,
    error: str | None,
) -> None:
    """Set `publish_state` and the error text of a course of the job's user."""
    conn.execute(
        "UPDATE course SET publish_state = %s, error = %s, updated_at = now() "
        "WHERE id = %s AND user_id = %s",
        (state, error, course_id, job.user_id),
    )


def _error_text(text: str) -> str:
    return text[:MAX_ERROR_CHARS]
