"""Scan extraction output hook: filter teachable blocks, resolve each concept in the topic, rewrite output (M20).

The worker posts `{blocks: [{id, concepts: [{word, name, definition, candidates}]}]}` for a `scan.extract`
job. The job payload carries `{area_id, topic_id, blocks: [{id, text}]}`. This hook skips every block the
teachable check rejects, resolves each concept of the other blocks with `resolve_item`, drops concepts the
owner ignores, and stores the rewritten result as the job output. Concepts that need the owner's choice
keep `conceptId` null and list their candidates.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, replace
from typing import Any

import psycopg

from kata_core.config import load_config
from kata_core.jobs.queue import Job, store_output
from kata_core.scan.auto_merge import maybe_merge
from kata_core.scan.resolve import ResolvedItem, is_ignored, normalise_name, resolve_item
from kata_core.scan.teachable import teachable
from kata_core.storage.concept_merges import active_merges_of, canonical_of, effective_state
from kata_core.storage.concepts import concept_definition, concept_label, concept_topic_id
from kata_core.storage.scan_blocks import block_concepts, remember_block_concepts
from kata_core.storage.taxonomy import topic_visible

# Keys the worker posts beside the blocks; copied to the rewritten output unchanged when present.
PASS_THROUGH_KEYS = ("engine",)


@dataclass(frozen=True, slots=True)
class _Block:
    """One payload block. `block_hash` and the page key enable the per-block concept memory."""

    id: int
    text: str
    block_hash: str | None


def extract_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Resolve a `scan.extract` output to the owner's topic, and rewrite the job output."""
    area_id, topic_id, page_key, blocks = _extract_payload(job)
    if not topic_visible(conn, job.user_id, topic_id):
        raise LookupError(f"topic {topic_id} is not visible to user {job.user_id}")
    cfg = load_config()
    max_blocks = int(cfg.get("scan", "max_blocks_per_job"))
    if len(blocks) > max_blocks:
        raise ValueError(f"job {job.id} has {len(blocks)} blocks, the limit is {max_blocks}")
    min_chars = int(cfg.get("scan", "min_block_chars"))
    threshold = float(cfg.get("scan", "alias_merge_threshold"))
    concepts_by_block = _concepts_by_block(output)

    result_blocks: list[dict[str, Any]] = []
    for block in blocks:
        ok, reason = teachable(block.text, min_chars)
        if not ok:
            result_blocks.append({"blockId": block.id, "skipped": reason, "concepts": []})
            continue
        concepts = _block_concepts(
            conn,
            job.user_id,
            topic_id,
            page_key,
            block,
            concepts_by_block.get(block.id, []),
            threshold,
        )
        result_blocks.append({"blockId": block.id, "concepts": concepts})
    result: dict[str, Any] = {"areaId": area_id, "topicId": topic_id, "blocks": result_blocks}
    for key in PASS_THROUGH_KEYS:
        if key in output:
            result[key] = output[key]
    if store_output(conn, job.id, job.user_id, result) is None:
        raise LookupError(f"job {job.id} of user {job.user_id} is not leased")


def _block_concepts(
    conn: psycopg.Connection[Any],
    user_id: int,
    topic_id: int,
    page_key: str | None,
    block: _Block,
    worker_concepts: list[dict[str, Any]],
    threshold: float,
) -> list[dict[str, Any]]:
    """Resolve one block's worker concepts. A worker concept reuses a remembered concept of the same
    block hash when the normalised name matches one of them, or when the block has one remembered
    concept and one extracted item. When the worker gave none, reuse the concepts remembered
    for the same block hash. An empty answer never overwrites the memory: it is kept for later scans."""
    remembered = _remembered_ids(conn, user_id, page_key, block.block_hash)
    concepts = [
        item
        for item in (
            _extracted_concept(
                conn, user_id, topic_id, concept, threshold, remembered, len(worker_concepts)
            )
            for concept in worker_concepts
        )
        if item is not None
    ]
    if page_key is None or block.block_hash is None:
        return concepts
    concept_ids = [item["conceptId"] for item in concepts if item["conceptId"] is not None]
    if concept_ids:
        remember_block_concepts(conn, user_id, page_key, block.block_hash, concept_ids)
    if not concepts:
        return _remembered_concepts(conn, user_id, topic_id, page_key, block.block_hash)
    return concepts


def _remembered_ids(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str | None,
    block_hash: str | None,
) -> list[int]:
    """Return the canonical concept ids remembered for this block; empty without a page key or hash."""
    if page_key is None or block_hash is None:
        return []
    return [
        canonical_of(conn, user_id, remembered_id)
        for remembered_id in block_concepts(conn, user_id, page_key, block_hash)
    ]


def _extracted_concept(
    conn: psycopg.Connection[Any],
    user_id: int,
    topic_id: int,
    concept: dict[str, Any],
    threshold: float,
    remembered: list[int],
    extracted_count: int,
) -> dict[str, Any] | None:
    """Return the output concept of one worker concept. A remembered concept it matches is reused
    with its id, so a re-scan keeps the concept (and the owner's mark) across topic and wording."""
    reused = _matching_remembered(conn, concept, remembered, extracted_count)
    if reused is None:
        return _resolve_concept(conn, user_id, topic_id, concept, threshold)
    if is_ignored(conn, user_id, reused):
        return None
    return _remembered_entry(conn, user_id, reused)


def _matching_remembered(
    conn: psycopg.Connection[Any],
    concept: dict[str, Any],
    remembered: list[int],
    extracted_count: int,
) -> int | None:
    """Return the remembered concept id this worker concept stands for, or None. One remembered
    concept and one extracted item always match; otherwise the normalised names must be equal.
    A which-one item (candidates given) never matches: the owner still picks its concept."""
    if not remembered or concept.get("candidates"):
        return None
    if len(remembered) == 1 and extracted_count == 1:
        return remembered[0]
    wanted = normalise_name(str(concept["name"]))
    for remembered_id in remembered:
        if normalise_name(concept_label(conn, remembered_id)) == wanted:
            return remembered_id
    return None


def _remembered_concepts(
    conn: psycopg.Connection[Any],
    user_id: int,
    topic_id: int,
    page_key: str,
    block_hash: str,
) -> list[dict[str, Any]]:
    """Rebuild the output concepts of the concept ids remembered for this block. A remembered id is
    mapped to its canonical concept first. Ignored ones are left out, and so are concepts outside
    `topic_id`: the page may have moved to another topic since."""
    concepts: list[dict[str, Any]] = []
    for concept_id in _remembered_ids(conn, user_id, page_key, block_hash):
        if concept_topic_id(conn, concept_id) != topic_id or is_ignored(conn, user_id, concept_id):
            continue
        concepts.append(_remembered_entry(conn, user_id, concept_id))
    return concepts


def _remembered_entry(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int
) -> dict[str, Any]:
    """Build the output concept of a remembered concept id. `state` stays None: a remembered concept
    already has its id, so the owner is not asked again."""
    label = concept_label(conn, concept_id)
    return {
        "word": label,
        "conceptId": concept_id,
        "label": label,
        "definition": "",
        "state": None,
        "candidates": [],
        "alsoKnownAs": _also_known_as(conn, user_id, concept_id),
    }


def _extract_payload(job: Job) -> tuple[int, int, str | None, list[_Block]]:
    """Read `{"area_id": n, "topic_id": n, "page_key": s?, "blocks": [{"id": n, "text": s, "block_hash": s?}]}`
    from the job payload. `page_key` and `block_hash` are optional: older clients omit them."""
    payload = json.loads(job.payload)
    if not isinstance(payload, dict):
        # Task spec: every bad payload or output is a ValueError, so the route answers one error kind.
        # task spec: ValueError, route answers one error kind
        raise ValueError(  # noqa: TRY004 - the spec pins ValueError, not TypeError
            f"job {job.id}: payload needs area_id, topic_id and blocks"
        )
    area_id, topic_id, raw = payload.get("area_id"), payload.get("topic_id"), payload.get("blocks")
    if type(area_id) is not int or type(topic_id) is not int or not isinstance(raw, list):
        raise ValueError(f"job {job.id}: payload needs area_id, topic_id and blocks")
    page_key = payload.get("page_key")
    if page_key is not None and not isinstance(page_key, str):
        raise ValueError(f"job {job.id}: page_key must be text when present")
    blocks: list[_Block] = []
    for entry in raw:
        if not isinstance(entry, dict) or type(entry.get("id")) is not int:
            raise ValueError(f"job {job.id}: every block needs an integer id")
        if not isinstance(entry.get("text"), str):
            # task spec: ValueError
            raise ValueError(f"job {job.id}: every block needs a text")  # noqa: TRY004 - the spec pins ValueError, not TypeError
        block_hash = entry.get("block_hash")
        if block_hash is not None and not isinstance(block_hash, str):
            raise ValueError(f"job {job.id}: block_hash must be text when present")
        blocks.append(_Block(entry["id"], entry["text"], block_hash))
    return area_id, topic_id, page_key, blocks


def _concepts_by_block(output: dict[str, Any]) -> dict[int, list[dict[str, Any]]]:
    """Index the worker's concepts by block id. A block the worker left out has no concepts."""
    raw = output.get("blocks")
    if not isinstance(raw, list):
        # task spec: ValueError
        raise ValueError("scan extract output needs a blocks list")  # noqa: TRY004 - the spec pins ValueError, not TypeError
    by_block: dict[int, list[dict[str, Any]]] = {}
    for entry in raw:
        if not isinstance(entry, dict) or type(entry.get("id")) is not int:
            raise ValueError("every block in scan extract output needs an integer id")
        concepts = entry.get("concepts")
        if not isinstance(concepts, list):
            # task spec: ValueError
            raise ValueError(  # noqa: TRY004 - the spec pins ValueError, not TypeError
                "every block in scan extract output needs a concepts list"
            )
        by_block[entry["id"]] = concepts
    return by_block


def _resolve_concept(
    conn: psycopg.Connection[Any],
    user_id: int,
    topic_id: int,
    concept: dict[str, Any],
    threshold: float,
) -> dict[str, Any] | None:
    """Resolve one worker concept. Returns None when the owner ignores the concept. A concept the
    worker says is the same as another one is merged into it, and the canonical concept is returned."""
    candidates = concept.get("candidates") or None
    item = resolve_item(
        conn,
        user_id,
        topic_id,
        str(concept["word"]),
        name=str(concept["name"]),
        definition=str(concept.get("definition", "")),
        candidates=candidates,
    )
    if item.concept_id is not None and is_ignored(conn, user_id, item.concept_id):
        return None
    if item.concept_id is not None:
        merge_id = maybe_merge(
            conn, user_id, topic_id, item.concept_id, concept.get("same_as"), threshold
        )
        if merge_id is not None:
            item = _canonical_item(conn, user_id, item)
    return _item_json(conn, user_id, item)


def _canonical_item(
    conn: psycopg.Connection[Any], user_id: int, item: ResolvedItem
) -> ResolvedItem:
    """Return `item` moved to the canonical concept of its id: label, definition and state come from there."""
    if item.concept_id is None:
        return item
    canonical_id = canonical_of(conn, user_id, item.concept_id)
    return replace(
        item,
        concept_id=canonical_id,
        label=concept_label(conn, canonical_id),
        definition=concept_definition(conn, canonical_id),
        state=effective_state(conn, user_id, canonical_id),
    )


def _also_known_as(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int | None
) -> list[dict[str, Any]]:
    """Return the active merges into `concept_id` as {mergeId, label}; empty when there is no concept."""
    if concept_id is None:
        return []
    return [
        {"mergeId": merge_id, "label": label}
        for merge_id, label in active_merges_of(conn, user_id, concept_id)
    ]


def _item_json(conn: psycopg.Connection[Any], user_id: int, item: ResolvedItem) -> dict[str, Any]:
    """Build one concept of the rewritten output. Ignored candidates are left out."""
    options = [
        {"conceptId": option_id, "label": label}
        for option_id, label in item.candidates
        if not is_ignored(conn, user_id, option_id)
    ]
    return {
        "word": item.word,
        "conceptId": item.concept_id,
        "label": item.label,
        "definition": item.definition,
        "state": item.state,
        "candidates": options,
        "alsoKnownAs": _also_known_as(conn, user_id, item.concept_id),
    }
