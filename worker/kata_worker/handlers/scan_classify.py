"""Job kind `scan.classify`: ask the router to classify one scanned page, post the result as the job output, or fail the job."""

from __future__ import annotations

import json
import logging
from typing import TYPE_CHECKING, Any

from kata_worker.chunk import longest_fit, request_bytes
from kata_worker.config import worker_config
from kata_worker.core_client import CoreError
from kata_worker.model import strip_fence
from kata_worker.providers.base import failure_detail, reason_code

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "scan.classify"
SCAN_CLASS = "scan_classify"
SCAN_SYSTEM_PROMPT = (
    "You classify one scanned page of course material for a trainer. The user message is JSON with "
    "page_key, text and taxonomy (a list of {area, topic}). Reply with one JSON object only, shaped as "
    '{"area": <text>, "topic": <text>, "candidates": [{"area": <text>, "topic": <text>}]}. '
    "Prefer an area and topic from the taxonomy; you may propose new names when none fits. "
    "Give candidates only when you are undecided, and at most as many as the taxonomy has entries. "
    "Do not wrap the JSON in a code fence."
)
SCAN_CHUNKS_SYSTEM_PROMPT = (
    "You classify one scanned page of course material for a trainer. The user message is JSON with "
    "page_key, chunks (a list of {id, head}: the first characters of each chunk of the page) and "
    "taxonomy (a list of {area, topic}). Reply with one JSON object only, shaped as "
    '{"area": <text>, "topic": <text>, "candidates": [{"area": <text>, "topic": <text>}], '
    '"picks": [<id>, ...]}. '
    "Prefer an area and topic from the taxonomy; you may propose new names when none fits. "
    "Give candidates only when you are undecided, and at most as many as the taxonomy has entries. "
    "picks lists the ids of the chunks that teach concepts; leave out navigation, lists of links "
    "and references. Use only ids from the chunks. "
    "Do not wrap the JSON in a code fence."
)

log = logging.getLogger(__name__)


def _is_pair(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and isinstance(value.get("area"), str)
        and isinstance(value.get("topic"), str)
    )


def _reply_object(reply: str) -> dict[str, Any]:
    """Read the model reply as one JSON object. Raise TypeError on another shape; ValueError on text that is not JSON."""
    data = json.loads(strip_fence(reply))
    if not isinstance(data, dict):
        raise TypeError("reply is not a JSON object")
    return data


def parse_classification(reply: str) -> dict[str, Any]:
    """Read the model reply: one JSON object with text `area` and `topic` and a `candidates` list of pairs.

    Raise TypeError on another shape; `json.loads` raises ValueError on text that is not JSON.
    A code fence around the reply is dropped first. A missing `candidates` key reads as no candidates.
    """
    data = _reply_object(reply)
    if not isinstance(data.get("area"), str) or not isinstance(data.get("topic"), str):
        raise TypeError("reply lacks a text area or topic")
    candidates = data.get("candidates", [])
    if not isinstance(candidates, list) or not all(_is_pair(item) for item in candidates):
        raise TypeError("candidates is not a list of {area, topic} objects")
    return {"area": data["area"], "topic": data["topic"], "candidates": candidates}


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


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Classify one leased scan page; post the classification as its output, or fail the job.

    A payload over `[relay] max_chunk_bytes` has its page text cut to fit the cap. A payload with
    `chunks` is sent as heads only, and the output gains `picks`: the ids of the chunks that teach,
    and `unseen`: the ids of the chunks cut from the request, which the classifier never saw.
    """
    cap = int(worker_config().get("relay", "max_chunk_bytes"))
    try:
        system, user, chunk_ids, unseen_ids = _request(job.payload, cap)
        routed = router.route(SCAN_CLASS, system, user)
        result = parse_classification(routed.reply)
        if chunk_ids is not None and unseen_ids is not None:
            result["picks"] = _picks(_reply_object(routed.reply).get("picks"), chunk_ids)
            result["unseen"] = unseen_ids
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or parse failure must fail this job, not stop the worker
        log.warning("job %s failed while classifying the scan: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info("job %s classified the scan by provider %s", job.id, routed.provider)
    client.output(job.id, result)
