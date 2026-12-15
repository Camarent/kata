"""Job kind `scan.extract`: ask the router for the concepts of each block, post them as the job output, or fail the job.

The payload carries the area, the topic, the blocks ({id, text}) and `known`, the concept names of that topic.
A word that is an alias maps to one concept: its `name` is the canonical concept name, not the word.
"""

from __future__ import annotations

import json
import logging
import math
from typing import TYPE_CHECKING, Any

from kata_worker.chunk import request_bytes
from kata_worker.config import worker_config
from kata_worker.core_client import CoreError
from kata_worker.model_retry import ask_json
from kata_worker.providers.base import failure_detail, reason_code

if TYPE_CHECKING:
    from collections.abc import Callable

    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "scan.extract"
SCAN_CLASS = "scan_extract"
SCAN_SYSTEM_PROMPT = (
    "You read the blocks of a course page for a trainer. The user message is one JSON object with "
    "area, topic, blocks ([{id, text}]) and known (the concept names of this topic). "
    "For each block, list the concepts it teaches. Reply with one JSON object only, shaped as "
    '{"blocks": [{"id": <block id>, "concepts": [{"word": <text as written in the block>, '
    '"name": <canonical concept name>, "definition": <one sentence of at most 25 words>, "candidates": [<concept name>]}]}]}. '
    "Use the name from known when the concept is there. A synonym or alias is one concept: "
    "name it with the canonical concept name, not with the word. "
    "A concept name is a short noun phrase of at most 4 words, never a sentence or a definition. "
    "Fill candidates only when the word could mean several concepts; otherwise use an empty list. "
    'Optionally add "same_as": {"name": <known concept name>, "confidence": <number 0 to 1>} '
    "when the word clearly names a known concept under another name; omit same_as when unsure. "
    "Do not wrap the JSON in a code fence."
)

log = logging.getLogger(__name__)

# Same limit as MAX_NAME_CHARS in core/kata_core/scan/auto_merge.py; worker must not import core.
MAX_NAME_CHARS = 200


def _text_list(value: object, what: str) -> None:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise TypeError(f"{what} is not a list of text")


def _is_valid_same_as(value: object) -> bool:
    """True when `same_as` is absent or null, or an object with a text name of 1..MAX_NAME_CHARS and a confidence in 0..1."""
    if value is None:
        return True
    if not isinstance(value, dict):
        return False
    name = value.get("name")
    if not isinstance(name, str) or not 1 <= len(name) <= MAX_NAME_CHARS:
        return False
    confidence = value.get("confidence")
    if isinstance(confidence, bool) or not isinstance(confidence, int | float):
        return False
    return not math.isnan(confidence) and 0 <= confidence <= 1


def parse_extraction(data: Any) -> list[dict[str, Any]]:
    """Read the decoded model reply: one JSON object whose `blocks` list holds the concepts of each block.

    `ask_json` decodes the reply (fence strip, closer repair) and passes the value here. Every field is
    checked for its type; a bad shape raises TypeError. A bad `same_as` hint is an optional
    extra: it is removed from its concept and the concept keeps its other fields.
    """
    if not isinstance(data, dict) or not isinstance(data.get("blocks"), list):
        raise TypeError("reply is not an object with a blocks list")
    blocks: list[dict[str, Any]] = data["blocks"]
    for block in blocks:
        if not isinstance(block, dict) or not isinstance(block.get("concepts"), list):
            raise TypeError("a block in the reply is not an object with a concepts list")
        if isinstance(block.get("id"), bool) or not isinstance(block.get("id"), int):
            raise TypeError("a block in the reply lacks an integer id")
        for concept in block["concepts"]:
            if not isinstance(concept, dict):
                raise TypeError("a concept in the reply is not an object")
            for key in ("word", "name", "definition"):
                if not isinstance(concept.get(key), str):
                    raise TypeError(f"a concept in the reply lacks a text {key}")
            _text_list(concept.get("candidates"), "a concept's candidates")
            if not _is_valid_same_as(concept.get("same_as")):
                log.warning("dropped a bad same_as hint of concept %s", concept["word"])
                del concept["same_as"]
    return blocks


def _check_block(data: dict[str, Any], block: dict[str, Any], cap: int) -> None:
    """Raise ValueError when the block alone, in one request, is over the cap; the extension sends chunks sized to fit."""
    if request_bytes(SCAN_SYSTEM_PROMPT, json.dumps({**data, "blocks": [block]})) > cap:
        raise ValueError(f"block {block['id']} alone is over the relay cap; send a smaller chunk")


def _split_payload(payload: str, cap: int) -> list[str]:
    """Payloads that each fit the cap: the blocks packed in input order; a block too long alone raises ValueError."""
    data = json.loads(payload)

    def body(blocks: list[dict[str, Any]]) -> str:
        return json.dumps({**data, "blocks": blocks})

    base = request_bytes(SCAN_SYSTEM_PROMPT, body([]))
    if base > cap:
        raise ValueError("the scan.extract request without blocks is over the relay cap")
    # Running request size: the empty-list request plus each block's JSON, with ", " between blocks.
    groups: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    size = base
    for block in data["blocks"]:
        _check_block(data, block, cap)
        item = len(json.dumps(block).encode())
        grown = size + item + (2 if current else 0)
        if current and grown > cap:
            groups.append(current)
            current = [block]
            size = base + item
        else:
            current.append(block)
            size = grown
    if current:
        groups.append(current)
    return [body(group) for group in groups]


def _payloads(payload: str, cap: int) -> list[str]:
    """The payload as one request when it fits the cap, else as several requests that each fit."""
    if request_bytes(SCAN_SYSTEM_PROMPT, payload) <= cap:
        return [payload]
    return _split_payload(payload, cap)


def _half_shrink(dropped: list[dict[str, Any]]) -> Callable[[str], str]:
    """A shrink for `ask_json`: keep the first half of the blocks, append the rest to `dropped`."""

    def shrink(payload: str) -> str:
        data = json.loads(payload)
        blocks: list[dict[str, Any]] = data["blocks"]
        if len(blocks) < 2:
            return payload
        keep = (len(blocks) + 1) // 2
        dropped.extend(blocks[keep:])
        return json.dumps({**data, "blocks": blocks[:keep]})

    return shrink


def _ask_request(router: Router, payload: str) -> tuple[list[dict[str, Any]], str, bool]:
    """Ask for one request's blocks. Blocks cut by a shrunk retry get one more request, so none is lost.

    Returns (blocks, engine, repaired): repaired is True when any reply of the request needed closers.
    """
    data = json.loads(payload)
    dropped: list[dict[str, Any]] = []
    first = ask_json(
        router,
        SCAN_CLASS,
        SCAN_SYSTEM_PROMPT,
        payload,
        parse_extraction,
        shrink=_half_shrink(dropped),
    )
    blocks: list[dict[str, Any]] = list(first.value)
    engine, repaired = first.engine, first.repaired
    if dropped:
        rest_payload = json.dumps({**data, "blocks": dropped})
        rest = ask_json(router, SCAN_CLASS, SCAN_SYSTEM_PROMPT, rest_payload, parse_extraction)
        blocks.extend(rest.value)
        engine, repaired = rest.engine, repaired or rest.repaired
    # Shrinks cut the blocks in a different order than the input; join them back in input order.
    position = {block["id"]: index for index, block in enumerate(data["blocks"])}
    blocks.sort(key=lambda block: position.get(block.get("id"), len(position)))
    return blocks, engine, repaired


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Extract the concepts of the blocks of one leased job; post them as its output, or fail the job.

    A payload over `[relay] max_chunk_bytes` goes out as several requests; the blocks of their replies
    are joined in input order. One failed request fails the whole job. The output carries
    `repaired: true` only when a reply needed closers appended.
    """
    cap = int(worker_config().get("relay", "max_chunk_bytes"))
    try:
        blocks: list[dict[str, Any]] = []
        engine = ""
        repaired = False
        for payload in _payloads(job.payload, cap):
            part, engine, part_repaired = _ask_request(router, payload)
            blocks.extend(part)
            repaired = repaired or part_repaired
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or parse failure must fail this job, not stop the worker
        log.warning("job %s failed while extracting concepts: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info("job %s extracted concepts of %d blocks", job.id, len(blocks))
    output: dict[str, Any] = {"blocks": blocks, "engine": engine}
    if repaired:
        output["repaired"] = True
    client.output(job.id, output)
