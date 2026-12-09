"""The user a job runs for and the task class it runs as, carried down the call stack in ContextVars.

The loop sets the user around each handled job; a provider reads it to act for the job's owner.
The router sets the task class around each routed call; a provider reads it to name the class in a relay request.
Outside a job, `get_job_user()` returns None and `get_task_class()` returns "".
"""

from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from contextvars import ContextVar

_JOB_USER: ContextVar[int | None] = ContextVar("kata_worker_job_user", default=None)
_TASK_CLASS: ContextVar[str] = ContextVar("kata_worker_task_class", default="")


@contextmanager
def current_task_class(task_class: str) -> Generator[None]:
    """Make `task_class` the routed task class for the body; the previous value is restored on exit."""
    token = _TASK_CLASS.set(task_class)
    try:
        yield
    finally:
        _TASK_CLASS.reset(token)


def get_task_class() -> str:
    """The task class of the routed call being made, or "" outside a routed call."""
    return _TASK_CLASS.get()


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
