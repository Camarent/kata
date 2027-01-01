"""Tagging job queue: per-user jobs leased by workers, with expiring leases.

Every function runs on the caller's connection and leaves the transaction open:
the caller commits. `claim_next` locks its row with FOR UPDATE SKIP LOCKED, so
concurrent workers never claim the same job until the lock is released.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

JOB_COLUMNS = (
    "id, user_id, payload, status, lease_expires_at, attempts, result_topic_id, kind, output"
)
DEFAULT_KIND = "tag"
# The stored output `error` of a job its owner cancelled.
CANCELLED_ERROR = "cancelled"
# A study.ask payload with this marker (written by queue_ask(scrub_prompt=True)) loses its prompt
# when the job ends: the prompt holds the learner's paragraph, which must not outlive the ask.
# The kind equals asks.STUDY_ASK_KIND; asks imports this module, so the value is repeated here.
PROMPT_SCRUB_KEY = "scrub_prompt"
PROMPT_SCRUB_MARKER = f'"{PROMPT_SCRUB_KEY}": true'
PROMPT_SCRUB_KIND = "study.ask"
# SQL value of `payload` after a job ends: the scrubbed payload, or the payload unchanged. Only a
# marked study.ask payload is cast to jsonb, so other payloads keep their bytes.
PROMPT_SCRUB_SQL = (
    f"CASE WHEN kind = '{PROMPT_SCRUB_KIND}' AND strpos(payload, '{PROMPT_SCRUB_MARKER}') > 0 "
    "THEN jsonb_set(payload::jsonb, '{prompt}', '\"\"')::text ELSE payload END"
)
# Kinds that yield to every other claimable kind: a bulk backlog must not hold up interactive work.
BACKGROUND_KINDS: tuple[str, ...] = ("scan.match",)


@dataclass(frozen=True)
class Job:
    id: int
    user_id: int
    payload: str
    status: str
    lease_expires_at: datetime | None
    attempts: int
    result_topic_id: int | None
    kind: str
    output: dict[str, Any] | None


def _job(row: tuple[Any, ...]) -> Job:
    return Job(*row)


def enqueue(
    conn: psycopg.Connection[Any],
    user_id: int,
    payload: str,
    kind: str = DEFAULT_KIND,
    run_after: datetime | None = None,
) -> int:
    """Queue a job of `kind` for `user_id`. Returns the new job id.

    With `run_after` set, the job is not claimed before that time; None runs it as soon as queued.
    """
    row = conn.execute(
        "INSERT INTO jobs (user_id, payload, status, kind, run_after) "
        "VALUES (%s, %s, 'queued', %s, %s) RETURNING id",
        (user_id, payload, kind, run_after),
    ).fetchone()
    if row is None:
        raise RuntimeError("enqueue: INSERT ... RETURNING id returned no row")
    job_id: int = row[0]
    return job_id


def scheduled_job(
    conn: psycopg.Connection[Any], user_id: int, payload: str, kind: str
) -> int | None:
    """Id of the user's newest queued, leased or done job of `kind` with exactly this payload, else None."""
    row = conn.execute(
        "SELECT id FROM jobs WHERE user_id = %s AND kind = %s AND payload = %s "
        "AND status IN ('queued', 'leased', 'done') ORDER BY id DESC LIMIT 1",
        (user_id, kind, payload),
    ).fetchone()
    return None if row is None else int(row[0])


def fail_exhausted(
    conn: psycopg.Connection[Any],
    user_id: int | None,
    kinds: tuple[str, ...],
    now: datetime,
    max_attempts: int,
) -> None:
    """Mark failed the expired leases that already used `max_attempts` attempts.

    A job whose handler process dies is re-leased on every expiry; this stops that loop.
    """
    conn.execute(
        "UPDATE jobs SET status = 'failed', lease_expires_at = NULL, "
        f"payload = {PROMPT_SCRUB_SQL} "
        "WHERE (%s::int IS NULL OR user_id = %s) AND kind = ANY(%s) "
        "AND status = 'leased' AND lease_expires_at <= %s AND attempts >= %s",
        (user_id, user_id, list(kinds), now, max_attempts),
    )


def _lease_length_sql(
    lease_seconds: int, lease_seconds_by_kind: Mapping[str, int] | None
) -> tuple[str, list[Any]]:
    """SQL for the lease length as an interval, with its parameters, in claim order.

    The SQL text holds placeholders only; every kind and length is a parameter.
    """
    if not lease_seconds_by_kind:
        return "(%s * INTERVAL '1 second')", [lease_seconds]
    whens = " ".join("WHEN %s THEN %s" for _ in lease_seconds_by_kind)
    params: list[Any] = [item for pair in lease_seconds_by_kind.items() for item in pair]
    return f"((CASE kind {whens} ELSE %s END) * INTERVAL '1 second')", [*params, lease_seconds]


def claim_next(
    conn: psycopg.Connection[Any],
    user_id: int | None,
    now: datetime,
    lease_seconds: int,
    kinds: tuple[str, ...] = (DEFAULT_KIND,),
    max_attempts: int | None = None,
    lease_seconds_by_kind: Mapping[str, int] | None = None,
    background_kinds: tuple[str, ...] = BACKGROUND_KINDS,
) -> Job | None:
    """Lease the oldest job of `user_id` with a kind in `kinds`: queued, or lease expired.

    A job whose kind is in `background_kinds` is claimed only after every other claimable job.
    `user_id` None leases across all users (a machine worker).
    A queued job with run_after later than `now` is not yet claimable.
    The claimed job is set to leased with lease_expires_at = now + lease, where lease is
    `lease_seconds_by_kind[kind]` when the job's kind is a key there, else `lease_seconds`.
    attempts + 1. With `max_attempts`, an expired lease that used them all is marked failed first.
    Returns None when no job is claimable.
    """
    if max_attempts is not None:
        fail_exhausted(conn, user_id, kinds, now, max_attempts)
    picked = conn.execute(
        "SELECT id FROM jobs "
        "WHERE (%s::int IS NULL OR user_id = %s) AND kind = ANY(%s) AND ((status = 'queued' "
        "AND (run_after IS NULL OR run_after <= %s)) "
        "OR (status = 'leased' AND lease_expires_at <= %s)) "
        "ORDER BY (kind = ANY(%s)), id LIMIT 1 FOR UPDATE SKIP LOCKED",
        (user_id, user_id, list(kinds), now, now, list(background_kinds)),
    ).fetchone()
    if picked is None:
        return None
    lease_sql, lease_params = _lease_length_sql(lease_seconds, lease_seconds_by_kind)
    row = conn.execute(
        f"UPDATE jobs SET status = 'leased', lease_expires_at = %s + {lease_sql}, "  # nosec B608 - lease_sql holds only the placeholders built by _lease_length_sql, the values are parameters
        "attempts = attempts + 1 "
        f"WHERE id = %s RETURNING {JOB_COLUMNS}",
        (now, *lease_params, picked[0]),
    ).fetchone()
    if row is None:
        raise RuntimeError("claim_next: UPDATE ... RETURNING returned no row for the picked job")
    return _job(row)


def extend_lease(
    conn: psycopg.Connection[Any],
    job_id: int,
    user_id: int | None,
    now: datetime,
    lease_seconds: int,
    lease_seconds_by_kind: Mapping[str, int] | None = None,
    lease_expires_at: datetime | None = None,
) -> datetime | None:
    """Restart the lease of a leased job of `user_id`: lease_expires_at = now + the job's lease length.

    The lease length is chosen as in `claim_next`. `lease_expires_at` pins the call to the lease the
    worker holds. Returns the new expiry, or None when the job is not leased by that user, the lease is
    stale, or it already expired (an expired lease is taken over by `claim_next`, never renewed).
    """
    lease_sql, lease_params = _lease_length_sql(lease_seconds, lease_seconds_by_kind)
    row = conn.execute(
        f"UPDATE jobs SET lease_expires_at = %s + {lease_sql} "  # nosec B608 - lease_sql holds only the placeholders built by _lease_length_sql, the values are parameters
        "WHERE id = %s AND (%s::int IS NULL OR user_id = %s) AND status = 'leased' "
        "AND lease_expires_at > %s "
        "AND (%s::timestamptz IS NULL OR lease_expires_at = %s) RETURNING lease_expires_at",
        (now, *lease_params, job_id, user_id, user_id, now, lease_expires_at, lease_expires_at),
    ).fetchone()
    return None if row is None else row[0]


def complete(
    conn: psycopg.Connection[Any],
    job_id: int,
    user_id: int | None,
    topic_id: int | None,
    lease_expires_at: datetime | None = None,
) -> bool:
    """Mark a leased job done with `topic_id` as its result.

    `user_id` None matches the job's owner whoever it is (a machine worker).
    `lease_expires_at` (the value `claim_next` returned) pins the call to that lease: a worker whose
    lease expired and was taken over by another cannot complete the new lease's job.
    Returns False when the job is not leased by that user (other owner, or not leased, or stale lease).
    """
    row = conn.execute(
        "UPDATE jobs SET status = 'done', result_topic_id = %s, lease_expires_at = NULL, "
        f"payload = {PROMPT_SCRUB_SQL} "
        "WHERE id = %s AND (%s::int IS NULL OR user_id = %s) AND status = 'leased' "
        "AND (%s::timestamptz IS NULL OR lease_expires_at = %s) RETURNING id",
        (topic_id, job_id, user_id, user_id, lease_expires_at, lease_expires_at),
    ).fetchone()
    return row is not None


def store_output(
    conn: psycopg.Connection[Any],
    job_id: int,
    user_id: int | None,
    output: dict[str, Any],
    lease_expires_at: datetime | None = None,
) -> Job | None:
    """Store `output` on a leased job of `user_id`; return the job.

    `user_id` None matches the job's owner whoever it is (a machine worker).
    `lease_expires_at` pins the call to the lease `claim_next` returned (see `complete`).
    Returns None when the job is not leased by that user (other owner, not leased, or stale lease).
    """
    row = conn.execute(
        f"UPDATE jobs SET output = %s WHERE id = %s AND (%s::int IS NULL OR user_id = %s) "  # nosec B608 - JOB_COLUMNS is a module constant, no user input reaches the SQL text
        f"AND status = 'leased' AND (%s::timestamptz IS NULL OR lease_expires_at = %s) "
        f"RETURNING {JOB_COLUMNS}",
        (Jsonb(output), job_id, user_id, user_id, lease_expires_at, lease_expires_at),
    ).fetchone()
    return None if row is None else _job(row)


def clear_output(conn: psycopg.Connection[Any], job_id: int, user_id: int) -> None:
    """Drop the stored output of a job of `user_id`; used when an output hook rejects the reply."""
    conn.execute(
        "UPDATE jobs SET output = NULL WHERE id = %s AND user_id = %s",
        (job_id, user_id),
    )


def fail(
    conn: psycopg.Connection[Any],
    job_id: int,
    user_id: int | None,
    lease_expires_at: datetime | None = None,
) -> bool:
    """Mark a leased job failed. `user_id` None matches the job's owner whoever it is.

    `lease_expires_at` pins the call to the lease `claim_next` returned (see `complete`).
    Returns False when it is not leased by that user, or the lease is stale.
    """
    row = conn.execute(
        "UPDATE jobs SET status = 'failed', lease_expires_at = NULL, "
        f"payload = {PROMPT_SCRUB_SQL} "
        "WHERE id = %s AND (%s::int IS NULL OR user_id = %s) AND status = 'leased' "
        "AND (%s::timestamptz IS NULL OR lease_expires_at = %s) RETURNING id",
        (job_id, user_id, user_id, lease_expires_at, lease_expires_at),
    ).fetchone()
    return row is not None


def cancel(conn: psycopg.Connection[Any], job_id: int, user_id: int) -> bool:
    """Mark a queued or leased job of `user_id` failed with the cancelled code, in one statement.

    Clears the lease and stores `{"error": CANCELLED_ERROR}` as the output. Returns False when no
    queued or leased job of `user_id` has that id (missing, another user's, or already done or failed).
    """
    row = conn.execute(
        "UPDATE jobs SET status = 'failed', lease_expires_at = NULL, output = %s, "
        f"payload = {PROMPT_SCRUB_SQL} "
        "WHERE id = %s AND user_id = %s AND status IN ('queued', 'leased') RETURNING id",
        (Jsonb({"error": CANCELLED_ERROR}), job_id, user_id),
    ).fetchone()
    return row is not None


def get_job(conn: psycopg.Connection[Any], job_id: int, user_id: int) -> Job | None:
    """Return the job when it belongs to `user_id`; None for another user's or a missing job."""
    row = conn.execute(
        f"SELECT {JOB_COLUMNS} FROM jobs WHERE id = %s AND user_id = %s",  # nosec B608 - JOB_COLUMNS is a module constant, no user input reaches the SQL text
        (job_id, user_id),
    ).fetchone()
    return None if row is None else _job(row)


def leased_owner(
    conn: psycopg.Connection[Any], job_id: int, lease_expires_at: datetime | None
) -> int | None:
    """The owner of job `job_id` when it is leased (and, when `lease_expires_at` is set, on that lease)."""
    row = conn.execute(
        "SELECT user_id FROM jobs WHERE id = %s AND status = 'leased' "
        "AND (%s::timestamptz IS NULL OR lease_expires_at = %s)",
        (job_id, lease_expires_at, lease_expires_at),
    ).fetchone()
    return None if row is None else int(row[0])


def payload_document_id(conn: psycopg.Connection[Any], job_id: int) -> int | None:
    """The `document_id` of job `job_id`'s payload, or None when the payload carries none."""
    row = conn.execute("SELECT payload FROM jobs WHERE id = %s", (job_id,)).fetchone()
    if row is None:
        return None
    try:
        data = json.loads(row[0])
    except json.JSONDecodeError:
        return None
    document_id = data.get("document_id") if isinstance(data, dict) else None
    if not isinstance(document_id, int) or isinstance(document_id, bool):
        return None
    return document_id


def topic_row(conn: psycopg.Connection[Any], topic_id: int) -> tuple[Any, ...] | None:
    """The `(id, category name, label)` row of topic `topic_id`, or None when it is missing."""
    row = conn.execute(
        "SELECT t.id, c.name, t.label FROM topics t JOIN categories c ON c.id = t.category_id "
        "WHERE t.id = %s",
        (topic_id,),
    ).fetchone()
    return None if row is None else tuple(row)
