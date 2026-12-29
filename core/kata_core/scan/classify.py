"""Scan classification output hook: match a classified page to the owner's taxonomy, or create it.

The worker posts `{area, topic, candidates}` for a `scan.classify` job. This hook matches the area
and topic case-insensitively against the taxonomy visible to the owner. A miss creates the area and
a private topic for the owner and marks the result `isNew`. The classification is cached per page,
and the job output is rewritten to the resolved ids and names.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

import psycopg

from kata_core.config import load_config
from kata_core.jobs.queue import Job, store_output
from kata_core.scan.usage import USAGE_KEY, well_formed_usage
from kata_core.storage.page_scan import get_classification, put_classification
from kata_core.storage.taxonomy import ensure_category, ensure_topic, list_visible_topics


def classify_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Resolve a `scan.classify` output to the owner's taxonomy, cache it, and rewrite the job output."""
    page_key = _page_key(job)
    area, topic = _primary(output)
    candidates = _candidates(output, int(load_config().get("scan", "max_candidates")))

    visible = list_visible_topics(conn, job.user_id)
    matched = _stored_topic(conn, job.user_id, page_key, visible) or _match(visible, area, topic)
    if matched is None:
        category_id = ensure_category(conn, area)
        topic_id = ensure_topic(conn, category_id, topic, owner_user_id=job.user_id)
        is_new = True
    else:
        topic_id, area, topic = matched
        category_id = ensure_category(conn, area)
        is_new = False

    put_classification(conn, job.user_id, page_key, topic_id, candidates)
    result = {
        "areaId": category_id,
        "topicId": topic_id,
        "area": area,
        "topic": topic,
        "isNew": is_new,
        "candidates": [
            {"topicId": match_id, "area": match_area, "topic": match_topic}
            for match_id, match_area, match_topic in match_candidates(visible, candidates)
        ],
    }
    if "picks" in output:
        result["picks"] = output["picks"]
    if isinstance(output.get("unseen"), list):
        result["unseen"] = output["unseen"]
    usage = well_formed_usage(output.get(USAGE_KEY))
    if usage is not None:
        result[USAGE_KEY] = usage
    if store_output(conn, job.id, job.user_id, result) is None:
        raise LookupError(f"job {job.id} of user {job.user_id} is not leased")


def match_taxonomy(taxonomy: Sequence[tuple[str, str]], area: str, topic: str) -> int | None:
    """Return the index of the first (area, topic) in `taxonomy` matching `area` and `topic`, ignoring case."""
    wanted = (area.lower(), topic.lower())
    for index, (taxonomy_area, taxonomy_topic) in enumerate(taxonomy):
        if (taxonomy_area.lower(), taxonomy_topic.lower()) == wanted:
            return index
    return None


def match_candidates(
    visible: list[tuple[int, str, str, bool]],
    candidates: Sequence[dict[str, str]],
) -> list[tuple[int, str, str]]:
    """Return (topic_id, area, topic) of each candidate that names a visible topic, ignoring case, in candidate order.

    When the caller's own topic and a shared one have the same name, the caller's own topic wins.
    A candidate with no visible topic is dropped.
    """
    by_name: dict[tuple[str, str], tuple[int, str, str]] = {}
    for topic_id, area, topic, private in visible:
        key = (area.lower(), topic.lower())
        if key not in by_name or private:
            by_name[key] = (topic_id, area, topic)
    matched: list[tuple[int, str, str]] = []
    for candidate in candidates:
        hit = by_name.get((candidate["area"].lower(), candidate["topic"].lower()))
        if hit is not None:
            matched.append(hit)
    return matched


def _stored_topic(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str,
    visible: list[tuple[int, str, str, bool]],
) -> tuple[int, str, str] | None:
    """Return (topic_id, area, topic) of the page's stored classification when that topic is still visible.
    A rescan keeps the stored topic, so the taxonomy match does not overwrite it. None on a miss."""
    stored = get_classification(conn, user_id, page_key)
    if stored is None:
        return None
    for topic_id, visible_area, visible_topic, _ in visible:
        if topic_id == stored[0]:
            return topic_id, visible_area, visible_topic
    return None


def _match(
    visible: list[tuple[int, str, str, bool]],
    area: str,
    topic: str,
) -> tuple[int, str, str] | None:
    """Return (topic_id, area, topic) of the first visible topic matching area and topic, ignoring case."""
    index = match_taxonomy(
        [(visible_area, visible_topic) for _, visible_area, visible_topic, _ in visible],
        area,
        topic,
    )
    if index is None:
        return None
    topic_id, visible_area, visible_topic, _ = visible[index]
    return topic_id, visible_area, visible_topic


def _page_key(job: Job) -> str:
    """Read `page_key` from the job payload. The payload carries `text` or `chunks`, and the worker reads them."""
    payload = json.loads(job.payload)
    page_key = payload.get("page_key") if isinstance(payload, dict) else None
    has_text = isinstance(payload.get("text"), str) if isinstance(payload, dict) else False
    has_chunks = isinstance(payload.get("chunks"), list) if isinstance(payload, dict) else False
    if not isinstance(page_key, str) or not page_key or not (has_text or has_chunks):
        raise ValueError(f"job {job.id}: payload needs page_key and text or chunks")
    return page_key


def _primary(output: dict[str, Any]) -> tuple[str, str]:
    """Read the output's `area` and `topic`. Each must be a non-empty string once trimmed."""
    area, topic = output.get("area"), output.get("topic")
    if not isinstance(area, str) or not isinstance(topic, str):
        # Task spec: every bad output is a ValueError, so the route answers one error kind.
        # task spec: ValueError, test_bad_output_raises_and_stores_nothing pins it
        raise ValueError("scan output needs text area and topic")  # noqa: TRY004 - the spec pins ValueError, not TypeError
    area, topic = area.strip(), topic.strip()
    if not area or not topic:
        raise ValueError("scan output area and topic must not be empty")
    return area, topic


def _candidates(output: dict[str, Any], limit: int) -> list[dict[str, str]]:
    """Read `{area, topic}` candidates. Malformed entries are dropped; the rest is capped at `limit`."""
    raw = output.get("candidates")
    if not isinstance(raw, list):
        return []
    kept: list[dict[str, str]] = []
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        area, topic = entry.get("area"), entry.get("topic")
        if not isinstance(area, str) or not isinstance(topic, str):
            continue
        area, topic = area.strip(), topic.strip()
        if area and topic:
            kept.append({"area": area, "topic": topic})
    return kept[:limit]
