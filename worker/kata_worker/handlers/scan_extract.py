"""Job kind `scan.extract`: ask the router for the concepts of each block, post them as the job output, or fail the job.

The payload carries the area, the topic, the blocks ({id, text}) and `known`, the concept names of that topic.
A word that is an alias maps to one concept: its `name` is the canonical concept name, not the word.
The model answers in tagged lines: BLOCK: <id>, then CONCEPT: <word> | <name> | <definition> lines.
"""

from __future__ import annotations

import json
import logging
import math
import re
from typing import TYPE_CHECKING, Any

from kata_worker.chunk import request_bytes
from kata_worker.config import worker_config
from kata_worker.core_client import CoreError
from kata_worker.model_retry import ask_lines
from kata_worker.providers.base import failure_detail, reason_code
from kata_worker.reply_lines import BadLine, split_fields, tagged_lines
from kata_worker.scan_call_log import CallLog, log_scan_job
from kata_worker.scan_lines import Row, parse_context, parse_edge, parse_mentioned, parse_point

if TYPE_CHECKING:
    from collections.abc import Callable

    from kata_worker.core_client import CoreClient, Job
    from kata_worker.model_retry import ModelRouter
    from kata_worker.providers.router import Router

KIND = "scan.extract"
SCAN_CLASS = "scan_extract"
SCAN_SYSTEM_PROMPT = (
    "You read the blocks of a course page for a trainer. The user message is one JSON object with "
    "area, topic, blocks ([{id, text}]) and known (the concept names of this topic). "
    "For each block, reply with a line BLOCK: <block id>, then a line "
    "CONCEPT: <word> | <name> | <one sentence of at most 25 words> for each concept it teaches. "
    "A concept is a named idea, method, thing or process that the block teaches and that a learner would study by name; "
    "a property, term or detail of a concept is not its own concept, write it as a POINT. "
    "A block with no concept still gets its CONTEXT, MENTIONED and EDGE lines. "
    "The word is the text as written in the block. "
    "Optional fields after the definition: | candidate: <name> (repeat), | same_as: <known name> | "
    "confidence: <0 to 1>. "
    "Use the name from known when the concept is there. "
    "A synonym or alias is one concept: name it with the canonical concept name, not with the word. "
    "A concept name is a short noun phrase of at most 4 words, never a sentence or a definition. "
    "Fill candidates only when the word could mean several concepts. "
    "Add same_as with confidence only when the word clearly names a known concept under another name; "
    "omit them when unsure. "
    "After the CONCEPT line of a concept, write the lines that belong to it: "
    "POINT: <question> | <answer> | <quote> | <core or detail>, then optional trailing fields "
    "type: <recall, why, apply or compare>, claim: <source>, scope: <public or private>; "
    "CONTEXT: <text>, then an optional scope: <public or private> field; "
    "MENTIONED: <name>; "
    "EDGE: <from> | <part of, requires, example of or related> | <to>. "
    "A claim (X says, according to, or the opinion of a named source) is a POINT with claim: <source>, never a plain fact. "
    "A taught fact is a POINT, never a CONTEXT. "
    "CONTEXT is background: history, origin, who introduced it and when, uses, anecdotes and examples from history. "
    "Write a CONTEXT line for every such fact in the block, also when it belongs to no concept, "
    "and keep the words of the block. A CONTEXT line that belongs to no concept comes right after its BLOCK line, "
    "before the first CONCEPT line of that block. Worked examples are POINTs. "
    "A process is a CONCEPT whose steps are concepts linked by EDGE part of. "
    "A name only mentioned in passing is MENTIONED, not a CONCEPT. "
    "Scope public only for general knowledge; otherwise scope private, or omit the scope. "
    "A quote is copied verbatim from the page, as bare text with no label. "
    "Separate fields with ' | ' only, never commas. "
    "Use the edge kind exactly as listed. "
    "Write only those lines: no prose, no code fence."
)

BLOCK_TAG = "BLOCK"
CONCEPT_TAG = "CONCEPT"
POINT_TAG = "POINT"
CONTEXT_TAG = "CONTEXT"
MENTIONED_TAG = "MENTIONED"
EDGE_TAG = "EDGE"
ROW_TAGS = (POINT_TAG, CONTEXT_TAG, MENTIONED_TAG, EDGE_TAG)
PROMPT_VERSION = "scan-extract-3"
CONCEPT_FIELDS = 3  # word, name, definition
CANDIDATE_LABEL = "candidate"
SAME_AS_LABEL = "same_as"
CONFIDENCE_LABEL = "confidence"
BLOCK_ID = re.compile(r"[0-9]+")

log = logging.getLogger(__name__)

# Same limit as MAX_NAME_CHARS in core/kata_core/scan/auto_merge.py; worker must not import core.
MAX_NAME_CHARS = 200


def _block_id(body: str) -> int | None:
    """The integer id of a BLOCK line, or None when the body is not a plain integer."""
    if not BLOCK_ID.fullmatch(body):
        return None
    return int(body)


def _confidence(text: str) -> float | None:
    """A confidence in 0..1, or None when the text is not a number there."""
    try:
        value = float(text)
    except ValueError:
        return None
    if math.isnan(value) or not 0 <= value <= 1:
        return None
    return value


def _same_as(name: str | None, confidence: float | None) -> dict[str, Any] | None:
    """The same_as hint, or None when the name is missing or not 1..MAX_NAME_CHARS, or the confidence is missing."""
    if name is None or confidence is None or not 1 <= len(name) <= MAX_NAME_CHARS:
        return None
    return {"name": name, "confidence": confidence}


def _optional_fields(fields: list[str]) -> tuple[list[str], list[str], str | None, float | None]:
    """Split the fields after the head into (definition parts, candidates, same_as name, confidence).

    A field that is not a known label is a definition part; an empty candidate is dropped.
    """
    definition_parts: list[str] = []
    candidates: list[str] = []
    same_as_name: str | None = None
    confidence: float | None = None
    for field in fields:
        label, sep, value = field.partition(":")
        key = label.strip().lower()
        value = value.strip()
        if sep and key == CANDIDATE_LABEL:
            if value:
                candidates.append(value)
        elif sep and key == SAME_AS_LABEL:
            same_as_name = value
        elif sep and key == CONFIDENCE_LABEL:
            confidence = _confidence(value)
        elif field:
            definition_parts.append(field)
    return definition_parts, candidates, same_as_name, confidence


def _concept(body: str) -> dict[str, Any] | None:
    """Read the body of a CONCEPT line; None when it has fewer than three fields or an empty word, name or definition.

    Fields split on a spaced pipe only, so `a || b` stays in one field. A field after the definition that is
    not a known label (candidate, same_as, confidence) is part of the definition, joined back with ` | `.
    An optional field that is not valid is dropped; a bad same_as hint leaves the concept in place without it.
    """
    fields = split_fields(body)
    if len(fields) < CONCEPT_FIELDS:
        return None
    word, name, head = fields[:CONCEPT_FIELDS]
    extra_parts, candidates, same_as_name, confidence = _optional_fields(fields[CONCEPT_FIELDS:])
    definition = " | ".join(part for part in [head, *extra_parts] if part)
    if not (word and name and definition):
        return None
    concept: dict[str, Any] = {
        "word": word,
        "name": name,
        "definition": definition,
        "candidates": candidates,
    }
    same_as = _same_as(same_as_name, confidence)
    if same_as is not None:
        concept["same_as"] = same_as
    elif same_as_name is not None:
        log.warning("dropped a bad same_as hint of concept %s", word)
    return concept


def _row(tag: str, body: str, concept: str | None) -> Row:
    """Parse the body of a POINT, CONTEXT, MENTIONED or EDGE line into its row; raise BadLine when it is bad."""
    if tag == POINT_TAG:
        return parse_point(body, concept)
    if tag == CONTEXT_TAG:
        return parse_context(body, concept, None)
    if tag == MENTIONED_TAG:
        return parse_mentioned(body)
    return parse_edge(body)


def parse_extraction_counted(reply: str) -> tuple[list[dict[str, Any]], int]:
    """Read the reply lines: each BLOCK line starts a block, its CONCEPT lines add concepts, its row lines add rows.

    A repeated BLOCK id goes on with the same block; blocks keep the order of their first BLOCK line.
    A row line (POINT, CONTEXT, MENTIONED, EDGE) belongs to the block of the last BLOCK line, and a POINT to the
    concept of the last CONCEPT line of that block. A BLOCK line resets the concept; a dropped CONCEPT line too.

    A CONCEPT line before any valid BLOCK line, a BLOCK line whose id is not an integer, a CONCEPT line with too
    few fields, and a row line that is bad or has no block are dropped and counted in one log line that holds no
    reply text. Returns the blocks and the count of dropped lines.
    Raise TypeError when the reply has no valid BLOCK line, or when it has a CONCEPT line and no block keeps a
    concept, so ask_lines asks again.
    """
    blocks: dict[int, dict[str, Any]] = {}
    current: dict[str, Any] | None = None
    concept_name: str | None = None
    dropped = 0
    has_concept_line = False
    for tag, body in tagged_lines(reply):
        if tag == BLOCK_TAG:
            block_id = _block_id(body)
            concept_name = None
            if block_id is None:
                dropped += 1
                current = None
                continue
            current = blocks.setdefault(block_id, {"id": block_id, "concepts": [], "rows": []})
        elif tag == CONCEPT_TAG:
            has_concept_line = True
            concept = _concept(body)
            concept_name = None
            if current is None or concept is None:
                dropped += 1
                continue
            current["concepts"].append(concept)
            concept_name = concept["name"]
        elif tag in ROW_TAGS:
            if current is None:
                dropped += 1
                continue
            try:
                current["rows"].append(_row(tag, body, concept_name))
            except BadLine:
                dropped += 1
    if dropped:
        log.warning(
            "scan extract reply: %d line(s) dropped for a bad BLOCK, CONCEPT or row line", dropped
        )
    if not blocks:
        raise TypeError("reply has no valid BLOCK line")
    if has_concept_line and not any(block["concepts"] for block in blocks.values()):
        raise TypeError("reply has CONCEPT lines and no block keeps a concept")
    return list(blocks.values()), dropped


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
    """A shrink for `ask_lines`: keep the first half of the blocks, append the rest to `dropped`."""

    def shrink(payload: str) -> str:
        data = json.loads(payload)
        blocks: list[dict[str, Any]] = data["blocks"]
        if len(blocks) < 2:
            return payload
        keep = (len(blocks) + 1) // 2
        dropped.extend(blocks[keep:])
        return json.dumps({**data, "blocks": blocks[:keep]})

    return shrink


def _ask_request(router: ModelRouter, payload: str) -> tuple[list[dict[str, Any]], str, int]:
    """Ask for one request's blocks. Blocks cut by a shrunk retry get one more request, so none is lost.

    Returns (blocks, engine, bad_lines): bad_lines counts the dropped lines of every reply this request made.
    """
    data = json.loads(payload)
    dropped: list[dict[str, Any]] = []
    first = ask_lines(
        router,
        SCAN_CLASS,
        SCAN_SYSTEM_PROMPT,
        payload,
        parse_extraction_counted,
        shrink=_half_shrink(dropped),
    )
    first_blocks, bad_lines = first.value
    blocks: list[dict[str, Any]] = list(first_blocks)
    engine = first.engine
    if dropped:
        rest_payload = json.dumps({**data, "blocks": dropped})
        rest = ask_lines(
            router, SCAN_CLASS, SCAN_SYSTEM_PROMPT, rest_payload, parse_extraction_counted
        )
        rest_blocks, rest_bad_lines = rest.value
        blocks.extend(rest_blocks)
        bad_lines += rest_bad_lines
        engine = rest.engine
    # Shrinks cut the blocks in a different order than the input; join them back in input order.
    position = {block["id"]: index for index, block in enumerate(data["blocks"])}
    blocks.sort(key=lambda block: position.get(block.get("id"), len(position)))
    return blocks, engine, bad_lines


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Extract the concepts of the blocks of one leased job; post them as its output, or fail the job.

    A payload over `[relay] max_chunk_bytes` goes out as several requests; the blocks of their replies
    are joined in input order. One failed request fails the whole job.
    """
    cap = int(worker_config().get("relay", "max_chunk_bytes"))
    counted = CallLog(router)
    try:
        blocks: list[dict[str, Any]] = []
        engine = ""
        bad_lines = 0
        for payload in _payloads(job.payload, cap):
            part, engine, part_bad_lines = _ask_request(counted, payload)
            blocks.extend(part)
            bad_lines += part_bad_lines
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or parse failure must fail this job, not stop the worker
        log.warning("job %s failed while extracting concepts: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    finally:
        log_scan_job(KIND, job, counted)
    log.info("job %s extracted concepts of %d blocks", job.id, len(blocks))
    client.output(
        job.id,
        {
            "blocks": blocks,
            "engine": engine,
            "bad_lines": bad_lines,
            "prompt_version": PROMPT_VERSION,
            "usage": counted.usage_rows(),
        },
    )
