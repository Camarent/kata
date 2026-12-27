"""Quiz source fetch and question caching: the steps of the `quiz.fetch` and `quiz.generate` jobs.

`fetch_source` runs in the job runner process: it checks the URL against the allowlist before any
fetch, fetches the plain text, and stores the source with its tier and licence. The model step
(`quiz.generate`) gets only the marked source text (`model_input`); its output hook validates the
reply with `parse_questions` against that same text and caches the questions.
"""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Any
from urllib.parse import urlsplit

import psycopg

from kata_core.jobs.queue import Job
from kata_core.quiz.allowlist import DEFAULT_SOURCES, HTTPS_SCHEME
from kata_core.quiz.fetch import fetch_text, quiz_headers
from kata_core.quiz.questions import QuizShapeError, build_prompt, parse_questions
from kata_core.storage.quiz import put_questions, put_source, source_text_sha256
from kata_core.storage.quiz_sources import allowed_tier, row_licence
from kata_core.text_fit import cut_text, json_bytes

logger = logging.getLogger(__name__)

# Seconds before one quiz source fetch is abandoned. Not configurable: the fetch has no secrets.
FETCH_TIMEOUT_SECONDS = 10.0
# The quiz context takes this share of one relay chunk; the source text takes the rest.
CONTEXT_CHUNK_DIVISOR = 4
# Quiz sources are fetched over https only, whatever the fetch module allows by default.
QUIZ_SCHEMES = frozenset({HTTPS_SCHEME})
LICENCE_NOT_RECORDED = "licence not recorded, link only"


def licence_for(conn: psycopg.Connection[Any], user_id: int, url: str) -> str:
    """The licence to record for `url`, never empty.

    A default source host gets its default source's licence. Any other host gets the licence on
    `user_id`'s row for it, or `LICENCE_NOT_RECORDED` when that row has none.
    """
    host = _host(url)
    for source in DEFAULT_SOURCES:
        if source.host == host:
            return f"{source.licence_name} ({source.licence_url})"
    licence_name, licence_url = row_licence(conn, user_id, host)
    if not licence_name:
        return LICENCE_NOT_RECORDED
    return f"{licence_name} ({licence_url})" if licence_url else licence_name


def context_budget(chunk_bytes: int) -> int:
    """Json bytes the quiz context may take of one relay chunk: a quarter of it."""
    return chunk_bytes // CONTEXT_CHUNK_DIVISOR


def source_budget(chunk_bytes: int, context: str) -> int:
    """Json bytes the source text may take: the relay chunk less the prompt around it and `context`.

    Empty source text leaves the prompt's json bytes less two outer quotes, so the source adds
    exactly its own json bytes less those two quotes.
    """
    return chunk_bytes - json_bytes(build_prompt("", context)) + 2


def fetch_source(
    conn: psycopg.Connection[Any],
    user_id: int,
    url: str,
    *,
    max_bytes: int,
    contact: str,
    text_budget: int,
) -> tuple[int, str]:
    """Check `url` against `user_id`'s trusted sources, fetch its text, store the source.

    `contact` is the `[quiz] fetch_contact` setting ("" for none), sent in the User-Agent.
    The text is cut to `text_budget` json bytes by `cut_text` before it is stored, so the stored
    digest is the digest of the text the model sees. Return `(source_id, text)`. Raises ValueError
    before any fetch when the URL is not a trusted source of this user. Fetch errors
    (`QuizFetchError`) propagate, so the job fails with nothing stored.
    """
    headers = quiz_headers(contact)
    tier = allowed_tier(conn, user_id, url)
    if tier is None:
        raise ValueError("quiz source is not on the trusted allowlist for this user")
    fetched = fetch_text(
        url,
        max_bytes=max_bytes,
        timeout_seconds=FETCH_TIMEOUT_SECONDS,
        allowed_schemes=QUIZ_SCHEMES,
        headers=headers,
    )
    text = cut_text(fetched, text_budget)
    if len(text) < len(fetched):
        logger.info(
            "quiz source from %s cut to %d of %d json bytes",
            _host(url),
            json_bytes(text),
            json_bytes(fetched),
        )
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    source_id = put_source(conn, url, int(tier), licence_for(conn, user_id, url), None, digest)
    return source_id, text


def generate_payload(source_id: int, text: str, context: str = "", *, chunk_bytes: int) -> str:
    """The `quiz.generate` job payload: source id, source text, context and the marked model prompt.

    The source text is cut to `source_budget` so the prompt fits `chunk_bytes` json bytes; a text
    that `fetch_source` already cut is unchanged. An empty `context` adds no context block.
    """
    text = cut_text(text, source_budget(chunk_bytes, context))
    prompt = build_prompt(text, context)
    return json.dumps({"source_id": source_id, "text": text, "context": context, "prompt": prompt})


def generate_payload_fields(job: Job) -> tuple[int, str]:
    """Read `{"source_id": n, "text": s}` from the job payload."""
    payload = json.loads(job.payload)
    source_id = payload.get("source_id") if isinstance(payload, dict) else None
    text = payload.get("text") if isinstance(payload, dict) else None
    if type(source_id) is not int or not isinstance(text, str):
        raise ValueError(f"job {job.id}: payload needs source_id and text")
    return source_id, text


def store_questions(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
    *,
    max_questions: int,
) -> int:
    """Validate the model reply in `output["raw"]` against the job's source text and cache it.

    Raises ValueError (`QuizShapeError` included) on a bad reply, with nothing stored. Returns the
    number of question rows added.
    """
    source_id, text = generate_payload_fields(job)
    # The payload text must be the text stored for that source: the reply is checked against it.
    stored_digest = source_text_sha256(conn, source_id)
    if stored_digest is None or stored_digest != hashlib.sha256(text.encode("utf-8")).hexdigest():
        raise ValueError(f"job {job.id}: payload text does not match quiz source {source_id}")
    raw = output.get("raw")
    if not isinstance(raw, str):
        raise QuizShapeError("quiz output needs the model reply as text in raw")
    questions = parse_questions(raw, text)[:max_questions]
    return put_questions(conn, source_id, questions, owner_user_id=job.user_id)


def _host(url: str) -> str:
    host = urlsplit(url).hostname
    if not host:
        raise ValueError("quiz source url has no host")
    return host
