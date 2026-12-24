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
from kata_core.scan.resolve import ResolvedItem, is_ignored, resolve_item
from kata_core.scan.teachable import teachable
from kata_core.storage.concept_merges import active_merges_of, canonical_of, effective_state
from kata_core.storage.concept_rank import UNMARKED
from kata_core.storage.concepts import concept_definition, concept_label
from kata_core.storage.scan_blocks import page_block_words, remember_block_concepts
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
    bad_lines = _bad_lines(output)

    result_blocks: list[dict[str, Any]] = []
    for block in blocks:
        ok, reason = teachable(block.text, min_chars)
        if not ok:
            result_blocks.append({"blockId": block.id, "skipped": reason, "concepts": []})
            continue
        worker_concepts = concepts_by_block.get(block.id, [])
        remembered = _remembered_words(conn, job.user_id, page_key, block.block_hash)
        concepts = _block_concepts(
            conn,
            job.user_id,
            topic_id,
            page_key,
            block,
            worker_concepts,
            threshold,
            remembered,
        )
        entry: dict[str, Any] = {"blockId": block.id, "concepts": concepts}
        if not worker_concepts and not remembered and bad_lines == 0:
            entry["noConcepts"] = True
        result_blocks.append(entry)
    result: dict[str, Any] = {
        "areaId": area_id,
        "topicId": topic_id,
        "blocks": result_blocks,
        "bad_lines": bad_lines,
    }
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
    remembered: dict[int, str | None],
) -> list[dict[str, Any]]:
    """Output concepts of one block. A block with remembered concepts keeps them: the output is those
    concepts (ignored ones left out) plus each worker concept that carries candidates, so the owner's
    pick still lands. Without memory, every worker concept is resolved. The concept ids and the word
    each was found under go to the memory; the first word of a concept is kept."""
    if not remembered:
        concepts = _resolved_concepts(conn, user_id, topic_id, worker_concepts, threshold)
        added = concepts
    else:
        pending = [concept for concept in worker_concepts if concept.get("candidates")]
        added = [
            item
            for item in _resolved_concepts(conn, user_id, topic_id, pending, threshold)
            if item["conceptId"] not in remembered
        ]
        concepts = remembered_outputs(conn, user_id, remembered)
        concepts.extend(added)
    if page_key is not None and block.block_hash is not None:
        _add_to_memory(conn, user_id, page_key, block.block_hash, added)
    return concepts


def _add_to_memory(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str,
    block_hash: str,
    added: list[dict[str, Any]],
) -> None:
    """Add the concept ids of `added` to the block's memory. Stored ids stay as they are, not
    canonicalised, so undoing a merge brings the merged concept back. Without a new id nothing is
    written."""
    new = [item for item in added if item["conceptId"] is not None]
    if not new:
        return
    stored = dict(page_block_words(conn, user_id, page_key).get(block_hash, {}))
    for item in new:
        stored.setdefault(item["conceptId"], item["word"])
    words = {concept_id: word for concept_id, word in stored.items() if word is not None}
    remember_block_concepts(conn, user_id, page_key, block_hash, stored.keys(), words)


def _remembered_words(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str | None,
    block_hash: str | None,
) -> dict[int, str | None]:
    """Return the canonical concept ids remembered for this block, each with the word it was stored
    under (None when unset). The first word of a concept is kept. Empty without a page key or hash."""
    if page_key is None or block_hash is None:
        return {}
    return _canonical_words(
        conn, user_id, page_block_words(conn, user_id, page_key).get(block_hash, {})
    )


def _canonical_words(
    conn: psycopg.Connection[Any],
    user_id: int,
    stored: dict[int, str | None],
) -> dict[int, str | None]:
    """Map the stored concept ids of a block to their canonical ids, keeping the first word of each."""
    words: dict[int, str | None] = {}
    for remembered_id, word in stored.items():
        words.setdefault(canonical_of(conn, user_id, remembered_id), word)
    return words


def remembered_concepts_by_block(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str,
) -> dict[str, list[dict[str, Any]]]:
    """Return the output concepts of every remembered block of a page, keyed by block hash, built the
    way a rescan builds them (`remembered_outputs`). Reads the page's memory once.

    A block whose concepts are all ignored keeps its key with an empty list: the block stays
    listed, so the caller sees every remembered block of the page."""
    return {
        block_hash: remembered_outputs(conn, user_id, _canonical_words(conn, user_id, stored))
        for block_hash, stored in page_block_words(conn, user_id, page_key).items()
    }


def _resolved_concepts(
    conn: psycopg.Connection[Any],
    user_id: int,
    topic_id: int,
    worker_concepts: list[dict[str, Any]],
    threshold: float,
) -> list[dict[str, Any]]:
    """Output concepts of the worker concepts, in order. Concepts the owner ignores are left out."""
    resolved = (
        _resolve_concept(conn, user_id, topic_id, concept, threshold) for concept in worker_concepts
    )
    return [item for item in resolved if item is not None]


def _remembered_entry(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int, word: str | None
) -> dict[str, Any]:
    """Build the output concept of a remembered concept id: its stored word (its label when none is
    stored), its definition and the owner's mark. The owner is not asked again."""
    label = concept_label(conn, concept_id)
    item = ResolvedItem(
        word=label if word is None else word,
        concept_id=concept_id,
        label=label,
        definition=concept_definition(conn, concept_id),
        state=effective_state(conn, user_id, concept_id),
    )
    return _item_json(conn, user_id, item)


def remembered_outputs(
    conn: psycopg.Connection[Any],
    user_id: int,
    remembered: dict[int, str | None],
) -> list[dict[str, Any]]:
    """Output concepts of the remembered concept ids, in order. Concepts the owner ignores are left out."""
    return [
        _remembered_entry(conn, user_id, concept_id, word)
        for concept_id, word in remembered.items()
        if not is_ignored(conn, user_id, concept_id)
    ]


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


def _bad_lines(output: dict[str, Any]) -> int:
    """Return the worker's count of bad lines; a missing count reads as 0. Raises ValueError on a non-integer."""
    value = output.get("bad_lines", 0)
    if type(value) is not int:
        raise ValueError(f"bad_lines must be an integer, got {value!r}")
    return value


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
    """Build one concept of the rewritten output. Ignored candidates are left out. A concept with no
    mark, or still waiting for a which-one answer, is UNMARKED, never null."""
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
        "state": UNMARKED if item.state is None else item.state,
        "candidates": options,
        "alsoKnownAs": _also_known_as(conn, user_id, item.concept_id),
    }
