"""Study asks: queue a model ask as a `study.ask` job and read it back as pending or answered.

The payload is JSON with `task_class`, `purpose`, `prompt` and `ref_ids`. Only the user who queued
an ask can read it.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

import psycopg

from kata_core.jobs.queue import PROMPT_SCRUB_KEY, Job, enqueue, get_job

STUDY_ASK_KIND = "study.ask"

STUDY_QUICK = "study_quick"
TUTOR = "tutor"
TASK_CLASSES = (STUDY_QUICK, TUTOR)

REWRITE = "rewrite"
GRADE = "grade"
EXPLAIN_BACK = "explain_back"
TRANSCRIPT = "transcript"
ASSISTANT = "assistant"
# Grade the learner answer to a tutor check question; the reply is a GRADE line (see tutor_check).
CHECK_GRADE = "check_grade"
PURPOSES = (REWRITE, GRADE, EXPLAIN_BACK, TRANSCRIPT, ASSISTANT, CHECK_GRADE)

# Code points the jsonb cast of a payload rejects: NUL and the surrogates U+D800 to U+DFFF.
_JSONB_UNSAFE = {code_point: None for code_point in (0, *range(0xD800, 0xE000))}

AskStatus = Literal["pending", "answered", "failed"]

# Job status -> ask status. A queued or leased job has no answer yet.
_STATUS_BY_JOB_STATUS: dict[str, AskStatus] = {
    "queued": "pending",
    "leased": "pending",
    "done": "answered",
    "failed": "failed",
}


@dataclass(frozen=True, slots=True)
class Ask:
    """A queued study ask, read from its job payload."""

    job_id: int
    user_id: int
    task_class: str
    purpose: str
    prompt: str
    ref_ids: dict[str, int]
    answer: str = ""


@dataclass(frozen=True, slots=True)
class AskState:
    """An ask as its user sees it: `output` is the job output once the ask is answered."""

    job_id: int
    status: AskStatus
    output: dict[str, Any] | None


def queue_ask(
    conn: psycopg.Connection[Any],
    user_id: int,
    task_class: str,
    purpose: str,
    prompt: str,
    ref_ids: Mapping[str, int],
    *,
    answer: str | None = None,
    scrub_prompt: bool = False,
) -> int:
    """Queue a study ask for `user_id` and return the job id.

    `answer` is the learner's own text the ask is about; it is stored in the payload only when given,
    and `ask_from_job` reads it back as `Ask.answer` (empty when the payload has none).
    `scrub_prompt` marks the payload so the job queue empties its prompt when the job ends.
    Raises ValueError when `task_class` is not one of TASK_CLASSES: nothing is queued then.
    """
    if task_class not in TASK_CLASSES:
        raise ValueError(f"study ask task class {task_class!r} is not one of {TASK_CLASSES}")
    body: dict[str, Any] = {
        "task_class": task_class,
        "purpose": without_jsonb_unsafe(purpose),
        "prompt": without_jsonb_unsafe(prompt),
        "ref_ids": dict(ref_ids),
    }
    if answer is not None:
        body["answer"] = without_jsonb_unsafe(answer)
    if scrub_prompt:
        body[PROMPT_SCRUB_KEY] = True
    return enqueue(conn, user_id, json.dumps(body), kind=STUDY_ASK_KIND)


def without_jsonb_unsafe(text: str) -> str:
    """Remove NUL and surrogate code points from `text`; the jsonb cast of a payload raises on them.

    Public so the route that takes learner text can clean it at its boundary too.
    """
    return text.translate(_JSONB_UNSAFE)


def ask_from_job(job: Job) -> Ask:
    """Read the ask in a `study.ask` job payload. Raises TypeError when a field has the wrong type."""
    payload = json.loads(job.payload)
    if not isinstance(payload, dict):
        raise TypeError(f"study ask job {job.id}: payload must be a JSON object")
    refs = payload.get("ref_ids")
    if not isinstance(refs, dict) or not all(
        isinstance(name, str) and isinstance(ref, int) for name, ref in refs.items()
    ):
        raise TypeError(f"study ask job {job.id}: ref_ids must map names to integer ids")
    return Ask(
        job_id=job.id,
        user_id=job.user_id,
        task_class=_text(job, payload, "task_class"),
        purpose=_text(job, payload, "purpose"),
        prompt=_text(job, payload, "prompt"),
        ref_ids=dict(refs),
        answer=_text(job, payload, "answer", default=""),
    )


def _text(job: Job, payload: dict[str, Any], key: str, default: str | None = None) -> str:
    value = payload.get(key, default)
    if not isinstance(value, str):
        raise TypeError(f"study ask job {job.id}: payload field {key!r} must be text")
    return value


def read_ask(conn: psycopg.Connection[Any], job_id: int, user_id: int) -> AskState | None:
    """Return the ask state for `user_id`; None for another user's or a missing ask."""
    job = get_job(conn, job_id, user_id)
    if job is None or job.kind != STUDY_ASK_KIND:
        return None
    status = _STATUS_BY_JOB_STATUS.get(job.status)
    if status is None:
        raise ValueError(f"study ask job {job_id}: unknown job status {job.status!r}")
    return AskState(job_id=job_id, status=status, output=job.output)
