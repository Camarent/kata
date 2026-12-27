"""Relay calls on the jobs queue: a user queues a request, a worker leases and answers it.

Every function runs on the caller's connection and leaves the transaction open: the caller
commits. Limits and the lease length come from the `[relay]` section of the passed config.
Answers and failures are pinned to the lease the worker took (`lease_expires_at` from `take_next`),
so a worker whose lease expired cannot answer a call another worker now holds.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any, Literal

import psycopg
from pydantic import BaseModel, ConfigDict, Field

from kata_core.config import Config
from kata_core.jobs.failure import FoundIn, SecretRule
from kata_core.jobs.queue import Job, claim_next, complete, enqueue, fail, get_job, store_output
from kata_core.relay.contract import NeutralResult, Target
from kata_core.relay.cost_guard import warn_on_soft_limit_crossing
from kata_core.storage.usage import add_addon_usage

RelayKind = Literal["relay.chat", "relay.cloud"]
RELAY_KIND: RelayKind = "relay.chat"
RELAY_CLOUD_KIND: RelayKind = "relay.cloud"
RELAY_KINDS: frozenset[str] = frozenset({RELAY_KIND, RELAY_CLOUD_KIND})
# Contract v2: each engine target maps to the one queue kind it is leased under. Single source for both.
RELAY_TARGET_KINDS: dict[Target, RelayKind] = {"local": RELAY_KIND, "cloud": RELAY_CLOUD_KIND}

# (user_id, kind) -> time of that user's last poll of /relay/next for that kind. Process memory only:
# a core restart forgets every poll, so presence reads False until the next poll (fail safe: the cloud is used).
_last_poll: dict[tuple[int, str], datetime] = {}


class RelayRefused(Exception):
    """A relay request or answer was refused: it is over its configured byte cap."""


class _NotLeased(Exception):
    """Internal: the lease no longer matches, so the store is rolled back."""


class FailureReason(StrEnum):
    """Fixed reason codes a worker may report for a failed relay call."""

    MODEL_ERROR = "model_error"
    TIMEOUT = "timeout"
    REFUSED = "refused"
    NO_KEY = "no_key"
    AUTH = "auth"
    MODEL_REJECTED = "model_rejected"
    NO_ENGINE = "no_engine"
    SECRET_BLOCKED = "secret_blocked"
    LOCAL_UNREACHABLE = "local_unreachable"
    LOCAL_TIMEOUT = "local_timeout"
    LOCAL_BUSY = "local_busy"
    CLOUD_ERROR = "cloud_error"
    ALL_FAILED = "all_failed"
    NO_CREDIT = "no_credit"
    KEY_REJECTED = "key_rejected"
    MODEL_NOT_FOUND = "model_not_found"
    TOO_LARGE = "too_large"
    OFFLINE = "offline"
    PERMISSION_MISSING = "permission_missing"


# A tier name is a routing-table key: lowercase letters, digits and dashes. The pattern keeps a newline
# or other control character out of the one log line each attempt trail is written to.
MAX_TIER_NAME_CHARS = 40
TIER_NAME_PATTERN = r"^[a-z0-9-]+$"


class Attempt(BaseModel):
    """One tier the add-on tried before it gave up: the tier name and why that tier failed."""

    model_config = ConfigDict(extra="forbid")

    tier: str = Field(max_length=MAX_TIER_NAME_CHARS, pattern=TIER_NAME_PATTERN)
    reason: FailureReason


def enqueue_call(
    conn: psycopg.Connection[Any],
    user_id: int,
    request: str,
    *,
    cfg: Config,
    kind: RelayKind = RELAY_KIND,
) -> int:
    """Queue `request` as a relay call of `kind` for `user_id`. Returns the job id.

    Raises ValueError for a kind other than the two relay kinds, and RelayRefused when the request
    is over `[relay] max_request_bytes` (in UTF-8 bytes).
    """
    if kind not in RELAY_KINDS:
        raise ValueError(f"relay kind {kind!r} is not one of {sorted(RELAY_KINDS)}")
    _refuse_over(request, cfg.get("relay", "max_request_bytes"), "request")
    return enqueue(conn, user_id, request, kind=kind)


def take_next(
    conn: psycopg.Connection[Any],
    user_id: int,
    now: datetime,
    *,
    cfg: Config,
    kinds: tuple[RelayKind, ...] = (RELAY_KIND,),
) -> Job | None:
    """Lease the oldest relay call of `user_id` with a kind in `kinds`. Returns None when none is waiting.

    The lease lasts `[relay] lease_seconds`; an expired lease is taken again by the next call,
    until a call has used `[relay] max_attempts` leases: then it is marked failed, not leased.
    """
    return claim_next(
        conn,
        user_id=user_id,
        now=now,
        lease_seconds=cfg.get("relay", "lease_seconds"),
        kinds=kinds,
        max_attempts=cfg.get("relay", "max_attempts"),
    )


def post_neutral_result(
    conn: psycopg.Connection[Any],
    job_id: int,
    user_id: int,
    result: NeutralResult,
    lease_expires_at: datetime,
    *,
    cfg: Config,
) -> bool:
    """Store a contract v2 `result` (as its `{v, engine, text, usage}` JSON) on a leased relay call.

    Raises RelayRefused when that JSON is over `[relay] max_answer_bytes` (in UTF-8 bytes).
    Returns False when the call is not leased by `user_id` under `lease_expires_at`.
    When `result` has usage, that usage is recorded for today (UTC) in the same transaction as the
    stored result, so a refused post records nothing.
    """
    output = result.model_dump(mode="json")
    _refuse_over(
        json.dumps(output, ensure_ascii=False), cfg.get("relay", "max_answer_bytes"), "answer"
    )

    def finish() -> bool:
        if not complete(conn, job_id, user_id, None, lease_expires_at):
            return False
        if result.usage is not None:
            day = datetime.now(UTC).date()
            model = result.usage.model or result.engine
            add_addon_usage(
                conn,
                user_id,
                day,
                model,
                result.usage.input_tokens,
                result.usage.output_tokens,
            )
            warn_on_soft_limit_crossing(
                conn,
                cfg,
                user_id,
                day,
                model,
                result.usage.input_tokens,
                result.usage.output_tokens,
            )
        return True

    return _store_and_finish(conn, job_id, user_id, output, lease_expires_at, finish)


def post_failure(
    conn: psycopg.Connection[Any],
    job_id: int,
    user_id: int,
    reason: FailureReason,
    lease_expires_at: datetime,
    *,
    rule: SecretRule | None = None,
    found_in: FoundIn | None = None,
    attempts: Sequence[Attempt] = (),
) -> bool:
    """Record `reason` as the failure of a leased relay call and mark it failed.

    `rule`, `found_in` and non-empty `attempts` are stored beside `reason` when given; a call with only
    `reason` stores only `reason`. Returns False when the call is not leased by `user_id` under `lease_expires_at`.
    """
    output: dict[str, Any] = {"reason": FailureReason(reason).value}
    if rule is not None:
        output["rule"] = rule
    if found_in is not None:
        output["found_in"] = found_in
    if attempts:
        output["attempts"] = [{"tier": item.tier, "reason": item.reason.value} for item in attempts]
    return _store_and_finish(
        conn,
        job_id,
        user_id,
        output,
        lease_expires_at,
        lambda: fail(conn, job_id, user_id, lease_expires_at),
    )


def poll(conn: psycopg.Connection[Any], job_id: int, user_id: int) -> Job | None:
    """Return the relay call `job_id` of `user_id`; None for another user's or a missing call."""
    return get_job(conn, job_id, user_id)


def record_poll(user_id: int, now: datetime, kind: str = RELAY_KIND) -> None:
    """Remember that the add-on of `user_id` polled for `kind` relay work at `now`.

    Every GET /relay/next calls it for each kind it asks for, 204 included. Process memory only:
    a core restart forgets it, and presence then reads False until the next poll.
    """
    _last_poll[(user_id, kind)] = now


def polled_recently(user_id: int, now: datetime, *, cfg: Config, kind: str = RELAY_KIND) -> bool:
    """True when the add-on of `user_id` last polled `kind` no more than `[relay] presence_window_seconds` before `now`.

    False when it never polled that kind since this process started. Presence is only a hint for routing:
    a False answer sends the call to the cloud.
    """
    last = _last_poll.get((user_id, kind))
    if last is None:
        return False
    window: float = cfg.get("relay", "presence_window_seconds")
    return (now - last).total_seconds() <= window


def _store_and_finish(
    conn: psycopg.Connection[Any],
    job_id: int,
    user_id: int,
    output: dict[str, Any],
    lease_expires_at: datetime,
    finish: Callable[[], bool],
) -> bool:
    """Store `output` on the leased call, then run `finish`: both happen or neither does.

    The savepoint undoes the store when `finish` returns False: a call that is not done keeps no answer.
    """
    try:
        with conn.transaction():
            if store_output(conn, job_id, user_id, output, lease_expires_at) is None:
                raise _NotLeased
            if not finish():
                raise _NotLeased
    except _NotLeased:
        return False
    return True


def _refuse_over(text: str, cap: int, what: str) -> None:
    size = len(text.encode("utf-8"))
    if size > cap:
        raise RelayRefused(f"relay {what} is {size} bytes, over the cap of {cap} bytes")
