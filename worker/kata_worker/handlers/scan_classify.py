"""Job kind `scan.classify`: ask the router to classify one scanned page, post the result as the job output, or fail the job."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from kata_worker.chunk import longest_fit, request_bytes
from kata_worker.config import worker_config
from kata_worker.core_client import CoreError
from kata_worker.model_retry import ask_lines
from kata_worker.providers.base import failure_detail, reason_code
from kata_worker.reply_lines import PIPE, BadLine, require_fields, split_fields, tagged_lines
from kata_worker.scan_call_log import CallLog

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "scan.classify"
SCAN_CLASS = "scan_classify"
CLASS_LINE = "CLASS"
CANDIDATE_LINE = "CANDIDATE"
PICKS_LINE = "PICKS"
PICKS_SEPARATOR = ","
SCAN_SYSTEM_PROMPT = (
    "You classify one scanned page of course material for a trainer. The user message is JSON with "
    "page_key, text and taxonomy (a list of {area, topic}). Reply with one line CLASS: <area> | <topic>, "
    "then one CANDIDATE: <area> | <topic> line per candidate. "
    "Prefer an area and topic from the taxonomy; you may propose new names when none fits. "
    "Give candidates only when undecided, and at most as many as the taxonomy has entries. "
    "Write area, topic and candidates in the language of the page text. "
    "Reply with these lines only: no prose, no code fence."
)
SCAN_CHUNKS_SYSTEM_PROMPT = (
    "You classify one scanned page of course material for a trainer. The user message is JSON with "
    "page_key, chunks (a list of {id, head}: the first characters of each chunk of the page) and "
    "taxonomy (a list of {area, topic}). Reply with one line CLASS: <area> | <topic>, then one "
    "CANDIDATE: <area> | <topic> line per candidate, then one PICKS: <id>, <id> line. "
    "Prefer an area and topic from the taxonomy; you may propose new names when none fits. "
    "Give candidates only when undecided, and at most as many as the taxonomy has entries. "
    "PICKS lists the ids of the chunks that teach concepts; leave out navigation, lists of links "
    "and references. Use only ids from the chunks. "
    "Write area, topic and candidates in the language of the page text. "
    "Reply with these lines only: no prose, no code fence."
)

log = logging.getLogger(__name__)


def _pair(body: str) -> dict[str, str]:
    """Read one `area | topic` body as a pair; raise BadLine unless both fields are non-empty."""
    area, topic = require_fields(body, 2, PIPE)
    return {"area": area, "topic": topic}


def parse_classification(reply: str) -> dict[str, Any]:
    """Read the reply lines: the first well-formed CLASS line gives area and topic, each CANDIDATE line a candidate.

    A malformed CANDIDATE line is dropped and counted in one log line. Raise TypeError when the reply
    has no well-formed CLASS line.
    """
    classification: dict[str, str] | None = None
    candidates: list[dict[str, str]] = []
    dropped = 0
    for tag, body in tagged_lines(reply):
        if tag == CLASS_LINE and classification is None:
            try:
                classification = _pair(body)
            except BadLine:
                continue
        elif tag == CANDIDATE_LINE:
            try:
                candidates.append(_pair(body))
            except BadLine:
                dropped += 1
    if dropped:
        log.warning("dropped %d malformed CANDIDATE line(s) from a scan.classify reply", dropped)
    if classification is None:
        raise TypeError("reply has no well-formed CLASS line")
    return {**classification, "candidates": candidates}


def _int_or_none(token: str) -> int | None:
    try:
        return int(token)
    except ValueError:
        return None


def parse_picks(reply: str) -> list[int] | None:
    """The ids on the first PICKS line, a token that is no integer dropped; None when the reply has no PICKS line."""
    for tag, body in tagged_lines(reply):
        if tag == PICKS_LINE:
            ids = (_int_or_none(token) for token in split_fields(body, PICKS_SEPARATOR))
            return [pick for pick in ids if pick is not None]
    return None


def _picks(raw: Any, chunk_ids: list[Any]) -> list[Any]:
    """The model's picks that name a chunk of the page, in the model's order, each id once.

    Every chunk id is the answer when the picks are not a list or name no chunk of the page.
    A bool is not an id, though Python counts it as an int: `true` never names chunk 1.
    """
    if not isinstance(raw, list):
        return list(chunk_ids)
    kept: list[Any] = []
    for pick in raw:
        if type(pick) is int and pick in chunk_ids and pick not in kept:
            kept.append(pick)
    return kept or list(chunk_ids)


def _fit_payload(payload: str, cap: int) -> str:
    """The payload as it is when one request holds it, else with its page text cut to the longest prefix that fits.

    The page start carries the classification, so the text is cut, never split across requests.
    """
    if request_bytes(SCAN_SYSTEM_PROMPT, payload) <= cap:
        return payload
    data = json.loads(payload)
    text = data["text"]

    def fits(length: int) -> bool:
        return request_bytes(SCAN_SYSTEM_PROMPT, json.dumps({**data, "text": text[:length]})) <= cap

    return json.dumps({**data, "text": text[: longest_fit(len(text), fits)]})


def _chunk_request(data: dict[str, Any], cap: int) -> tuple[str, list[Any], list[Any]]:
    """The user message with the page text dropped and the chunks cut to the longest prefix that fits.

    Returns the message, the ids of the chunks it keeps and the ids of the chunks it dropped. The heads
    are the bound: no page text is sent.
    """
    chunks = data["chunks"]

    def fits(count: int) -> bool:
        return (
            request_bytes(SCAN_CHUNKS_SYSTEM_PROMPT, json.dumps({**data, "chunks": chunks[:count]}))
            <= cap
        )

    kept = chunks[: longest_fit(len(chunks), fits)]
    dropped = chunks[len(kept) :]
    return (
        json.dumps({**data, "chunks": kept}),
        [chunk["id"] for chunk in kept],
        [chunk["id"] for chunk in dropped],
    )


def _request(payload: str, cap: int) -> tuple[str, str, list[Any] | None, list[Any] | None]:
    """Return (system prompt, user message, kept chunk ids, dropped chunk ids) for a job.

    The id lists are None for a page with text only.
    """
    data = json.loads(payload)
    if not isinstance(data, dict) or not isinstance(data.get("chunks"), list):
        return SCAN_SYSTEM_PROMPT, _fit_payload(payload, cap), None, None
    data.pop("text", None)
    user, chunk_ids, dropped_ids = _chunk_request(data, cap)
    return SCAN_CHUNKS_SYSTEM_PROMPT, user, chunk_ids, dropped_ids


def _classification_parser(
    chunk_ids: list[Any] | None, unseen_ids: list[Any] | None
) -> Callable[[str], dict[str, Any]]:
    """The parser for one request: the classification, and for a chunked page its picks and unseen ids."""

    def parse(reply: str) -> dict[str, Any]:
        result = parse_classification(reply)
        if chunk_ids is not None and unseen_ids is not None:
            result["picks"] = _picks(parse_picks(reply), chunk_ids)
            result["unseen"] = unseen_ids
        return result

    return parse


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Classify one leased scan page; post the classification as its output, or fail the job.

    A payload over `[relay] max_chunk_bytes` has its page text cut to fit the cap. A payload with
    `chunks` is sent as heads only, and the output gains `picks`: the ids of the chunks that teach,
    and `unseen`: the ids of the chunks cut from the request, which the classifier never saw.
    """
    cap = int(worker_config().get("relay", "max_chunk_bytes"))
    counted = CallLog(router)
    try:
        system, user, chunk_ids, unseen_ids = _request(job.payload, cap)
        asked = ask_lines(
            counted, SCAN_CLASS, system, user, _classification_parser(chunk_ids, unseen_ids)
        )
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or parse failure must fail this job, not stop the worker
        log.warning("job %s failed while classifying the scan: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info("job %s classified the scan by engine %s", job.id, asked.engine)
    client.output(job.id, {**asked.value, "usage": counted.usage_rows()})
