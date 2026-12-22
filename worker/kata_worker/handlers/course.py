"""Job kind `course.generate`: ask the router for item drafts and post them as the job output, or fail the job."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from kata_worker.core_client import CoreError
from kata_worker.model_retry import ask_lines
from kata_worker.providers.base import failure_detail, reason_code
from kata_worker.reply_lines import BadLine, require_fields, tagged_lines

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "course.generate"
COURSE_CLASS = "generate_course"
COURSE_SYSTEM_PROMPT = (
    "You write practice items for a trainer. List one item per line, each line shaped as "
    "ITEM: <concept id> | <prompt> | <answer>. "
    "Use only the concept ids given in the request. "
    "Write each prompt and answer in the language of the concept labels. "
    "A concept description, when given, says which sense is meant. "
    "Inside a prompt or answer, write a pipe with no spaces around it. "
    "Write only those lines: no prose and no code fence."
)
ITEM_TAG = "ITEM"
ITEM_FIELDS = 3

log = logging.getLogger(__name__)


def parse_drafts(text: str) -> list[dict[str, Any]]:
    """Read the reply lines `ITEM: <concept id> | <prompt> | <answer>` into {concept_id, prompt, answer} dicts.

    A line with a non-integer concept id, a wrong field count or an empty field is dropped and
    counted in one log line that holds no reply text. A reply with no usable ITEM line raises
    TypeError, so ask_lines asks again.
    """
    drafts: list[dict[str, Any]] = []
    bad_lines = 0
    for tag, body in tagged_lines(text):
        if tag != ITEM_TAG:
            continue
        try:
            concept_text, prompt, answer = require_fields(body, ITEM_FIELDS)
        except BadLine:
            bad_lines += 1
            continue
        if not concept_text.isdecimal():
            bad_lines += 1
            continue
        drafts.append({"concept_id": int(concept_text), "prompt": prompt, "answer": answer})
    if bad_lines:
        log.warning(
            "course reply: %d ITEM line(s) dropped for a bad concept id or field count", bad_lines
        )
    if not drafts:
        raise TypeError("reply holds no usable ITEM line")
    return drafts


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Generate item drafts for one leased job; post them as its output, or fail the job."""
    try:
        asked = ask_lines(router, COURSE_CLASS, COURSE_SYSTEM_PROMPT, job.payload, parse_drafts)
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or parse failure must fail this job, not stop the worker
        log.warning("job %s failed while generating items: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    items: list[dict[str, Any]] = asked.value
    log.info(
        "job %s generated %d item drafts by engine %s in %d attempts",
        job.id,
        len(items),
        asked.engine,
        asked.attempts,
    )
    client.output(job.id, {"items": items})
