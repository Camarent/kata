"""Job kind `scan.extract`: ask the router for the concepts of each block, post them as the job output, or fail the job.

The payload carries the area, the topic, the blocks ({id, text}) and `known`, the concept names of that topic.
A word that is an alias maps to one concept: its `name` is the canonical concept name, not the word.
"""

from __future__ import annotations

import json
import logging
from typing import TYPE_CHECKING, Any

from kata_worker.chunk import request_bytes
from kata_worker.config import worker_config
from kata_worker.core_client import CoreError
from kata_worker.model import strip_fence
from kata_worker.providers.base import failure_detail, reason_code

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "scan.extract"
SCAN_CLASS = "scan_extract"
SCAN_SYSTEM_PROMPT = (
    "You read the blocks of a course page for a trainer. The user message is one JSON object with "
    "area, topic, blocks ([{id, text}]) and known (the concept names of this topic). "
    "For each block, list the concepts it teaches. Reply with one JSON object only, shaped as "
    '{"blocks": [{"id": <block id>, "concepts": [{"word": <text as written in the block>, '
    '"name": <canonical concept name>, "definition": <one line>, "candidates": [<concept name>]}]}]}. '
    "Use the name from known when the concept is there. A synonym or alias is one concept: "
    "name it with the canonical concept name, not with the word. "
    "A concept name is a short noun phrase of at most 4 words, never a sentence or a definition. "
    "Fill candidates only when the word could mean several concepts; otherwise use an empty list. "
    "Do not wrap the JSON in a code fence."
)

log = logging.getLogger(__name__)


def _text_list(value: object, what: str) -> None:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise TypeError(f"{what} is not a list of text")


def parse_extraction(reply: str) -> list[dict[str, Any]]:
    """Read the model reply: one JSON object whose `blocks` list holds the concepts of each block.

    Every field is checked for its type; a bad shape raises TypeError and nothing is dropped silently.
    `json.loads` raises ValueError on text that is not JSON. A code fence around the reply is dropped first.
    """
    data = json.loads(strip_fence(reply))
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


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Extract the concepts of the blocks of one leased job; post them as its output, or fail the job.

    A payload over `[relay] max_chunk_bytes` goes out as several requests; the blocks of their replies
    are joined in input order. One failed request fails the whole job.
    """
    cap = int(worker_config().get("relay", "max_chunk_bytes"))
    try:
        blocks: list[dict[str, Any]] = []
        provider = model = ""
        for payload in _payloads(job.payload, cap):
            routed = router.route(SCAN_CLASS, SCAN_SYSTEM_PROMPT, payload)
            blocks.extend(parse_extraction(routed.reply))
            provider, model = routed.provider, routed.model
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or parse failure must fail this job, not stop the worker
        log.warning("job %s failed while extracting concepts: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info("job %s extracted concepts of %d blocks", job.id, len(blocks))
    client.output(job.id, {"blocks": blocks, "provider": provider, "model": model})
