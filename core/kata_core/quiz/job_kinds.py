"""Quiz job kinds, found by the job runner through `load_registry`.

`quiz.fetch` is a handler. Its payload is `{"url": s}`, with an optional `"page_text": s` next to the
url. The job runner checks the URL against the allowlist, fetches the source text, stores the source
and queues `quiz.generate`. `quiz.generate` has an output hook: it checks the worker's model reply
against the source text and caches the questions.
"""

from __future__ import annotations

import json
from typing import Any

import psycopg

from kata_core.config import process_config
from kata_core.jobs.queue import Job, enqueue
from kata_core.jobs.runner import Handler, OutputHook
from kata_core.quiz import service
from kata_core.quiz.context import build_context
from kata_core.quiz.questions import refuse_prompt_markers

QUIZ_FETCH_KIND = "quiz.fetch"
QUIZ_GENERATE_KIND = "quiz.generate"


def fetch_handler(conn: psycopg.Connection[Any], job: Job) -> None:
    """Fetch the allowlisted source named by `{"url": s}`, store it, and queue `quiz.generate`."""
    url, page_text = _fetch_payload(job)
    cfg = process_config()
    chunk_bytes = cfg.get("relay", "max_chunk_bytes")
    context = build_context(conn, job.user_id, page_text, service.context_budget(chunk_bytes))
    # Refuse a marker before the fetch stores a source row; the prompt build checks it again.
    refuse_prompt_markers(context)
    source_id, text = service.fetch_source(
        conn,
        job.user_id,
        url,
        max_bytes=cfg.get("quiz", "max_fetch_bytes"),
        contact=cfg.get("quiz", "fetch_contact"),
        text_budget=service.source_budget(chunk_bytes, context),
    )
    enqueue(
        conn,
        job.user_id,
        service.generate_payload(source_id, text, context, chunk_bytes=chunk_bytes),
        kind=QUIZ_GENERATE_KIND,
    )


def generate_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Validate a `quiz.generate` reply against its source text and cache the questions."""
    cfg = process_config()
    service.store_questions(
        conn,
        job,
        output,
        max_questions=cfg.get("quiz", "max_questions_per_source"),
    )


def _fetch_payload(job: Job) -> tuple[str, str]:
    """Return `(url, page_text)` from `{"url": s, "page_text": s}`; `page_text` is optional."""
    payload = json.loads(job.payload)
    url = payload.get("url") if isinstance(payload, dict) else None
    if not isinstance(url, str) or not url:
        raise ValueError(f"job {job.id}: payload needs a url")
    page_text = payload.get("page_text", "")
    if not isinstance(page_text, str):
        raise TypeError(f"job {job.id}: payload page_text must be a string")
    return url, page_text


HANDLERS: dict[str, Handler] = {QUIZ_FETCH_KIND: fetch_handler}
OUTPUT_HOOKS: dict[str, OutputHook] = {QUIZ_GENERATE_KIND: generate_output_hook}
