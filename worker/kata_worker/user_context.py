"""The user a job runs for, carried down the call stack in a ContextVar.

The loop sets it around each handled job; a provider reads it to act for the job's owner.
Outside a job, `get_job_user()` returns None.
"""

from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from contextvars import ContextVar

_JOB_USER: ContextVar[int | None] = ContextVar("kata_worker_job_user", default=None)


@contextmanager
def current_job_user(user_id: int | None) -> Generator[None]:
    """Make `user_id` the job user for the body; the previous value is restored on exit, even on error."""
    token = _JOB_USER.set(user_id)
    try:
        yield
    finally:
        _JOB_USER.reset(token)


def get_job_user() -> int | None:
    """The owner of the job being handled, or None outside a job."""
    return _JOB_USER.get()
