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
import logging
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg

from kata_core.config import Config, process_config
from kata_core.jobs.queue import Job, enqueue
from kata_core.learn.client import SECTION, LearnClient, LearnError, Misconfigured, learn_client
from kata_core.storage.users import get_sub
from kata_core.trainer.store import get_course, read_files

log = logging.getLogger(__name__)

KIND = "course.publish"
PUBLISH_STATES = frozenset({"queued", "building", "ready", "failed"})
FINAL_STATES = frozenset({"ready", "failed"})
MAX_ERROR_CHARS = 2000
COURSE_FILE = "course.json"
# Top-level files the platform does not take in a bundle: dropped from the copy that is sent.
DROPPED_FILES = frozenset({"ids.lock"})


def enabled(cfg: Config) -> bool:
    """True when the learn integration is on: `[learn_api] base_url` is set."""
    return bool(cfg.get(SECTION, "base_url"))


def handle(conn: psycopg.Connection[Any], job: Job) -> None:
    """Handler for `course.publish`: the first run PUTs the source, later runs poll the build."""
    cfg = process_config()
    with learn_client(cfg) as client:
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
        bundle = _bundle(files, client.learn_id(str(course_id)), cfg)
    except _BundleError as exc:
        _mark(conn, job, course_id, "failed", _error_text(str(exc)))
        return
    try:
        client.put_source(str(course_id), owner, bundle)
    except LearnError as exc:
        if isinstance(exc, Misconfigured):
            log.warning(
                "publish of course %s: learn client credentials are misconfigured", course_id
            )
        _mark(conn, job, course_id, "failed", _error_text(f"learn: {exc}"))
        return
    _mark(conn, job, course_id, "queued", None)
    _queue_poll(conn, job, cfg, course_id, 1)


class _BundleError(ValueError):
    """The course cannot be sent as a bundle; the message is the readable publish error."""


def _bundle(files: dict[str, str], learn_id: str, cfg: Config) -> dict[str, str]:
    """The bundle copy of the stored files: valid paths, no `ids.lock`, `course.json` with the learn id.

    The stored files are not changed. Raises `_BundleError` on a bad path, a bad `course.json` or a cap.
    """
    bundle: dict[str, str] = {}
    for path, text in files.items():
        if not _relative_path(path):
            raise _BundleError(f"publish: file path is not a relative path: {path!r}")
        if path not in DROPPED_FILES:
            bundle[path] = text
    bundle[COURSE_FILE] = _course_json(bundle.get(COURSE_FILE), learn_id)
    _check_caps(bundle, cfg)
    return bundle


def _relative_path(path: str) -> bool:
    """True for a `/` separated path with no empty, `.` or `..` part and no leading `/`."""
    return not path.startswith("/") and all(part not in ("", ".", "..") for part in path.split("/"))


def _course_json(text: str | None, learn_id: str) -> str:
    """The `course.json` of the bundle with `id` set to the learn id; a new one when none (or a blank one) is stored."""
    course: dict[str, Any] = {}
    if text is not None and text.strip():
        try:
            loaded = json.loads(text)
        except ValueError as exc:
            raise _BundleError("publish: course.json is not valid JSON") from exc
        if not isinstance(loaded, dict):
            raise _BundleError("publish: course.json is not a JSON object")
        course = loaded
    course["id"] = learn_id
    return json.dumps(course, ensure_ascii=False, indent=2) + "\n"


def _check_caps(bundle: dict[str, str], cfg: Config) -> None:
    """Refuse a bundle over `[learn_api] bundle_max_files`, `bundle_max_file_bytes` or `bundle_max_total_bytes`."""
    max_files = int(cfg.get(SECTION, "bundle_max_files"))
    max_file_bytes = int(cfg.get(SECTION, "bundle_max_file_bytes"))
    max_total_bytes = int(cfg.get(SECTION, "bundle_max_total_bytes"))
    if len(bundle) > max_files:
        raise _BundleError(f"publish: the course has {len(bundle)} files, the cap is {max_files}")
    total = 0
    for path, text in bundle.items():
        size = len(text.encode("utf-8"))
        if size > max_file_bytes:
            raise _BundleError(f"publish: file {path} is {size} bytes, the cap is {max_file_bytes}")
        total += size
    if total > max_total_bytes:
        raise _BundleError(f"publish: the course is {total} bytes, the cap is {max_total_bytes}")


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


def queue(conn: psycopg.Connection[Any], user_id: int, course_id: int) -> None:
    """Mark a course of `user_id` `queued` and queue its `course.publish` job, in the caller's transaction.

    The mark comes with the job, so the path shows the publish as pending until the runner
    has sent the source. Also used to retry a course whose last publish failed.
    """
    conn.execute(
        "UPDATE course SET publish_state = 'queued', error = NULL, updated_at = now() "
        "WHERE id = %s AND user_id = %s",
        (course_id, user_id),
    )
    enqueue(conn, user_id, json.dumps({"course_id": course_id}), kind=KIND)


def _error_text(text: str) -> str:
    return text[:MAX_ERROR_CHARS]
