"""Source-read output hook: validate the concept names a `track.source_read` job returns and resolve them.

The worker posts `{"concepts": [{"area", "topic", "name"}]}` for a job whose payload is
`{"track_id": n, "body": s}`. Each entry is kept only when its three fields are valid names. Area and
topic match the taxonomy visible to the owner, ignoring case; a miss creates a shared area when none matches and a private topic.
Each name resolves to a concept, ignored concepts and repeated ids are left out. The job output is
rewritten to `{"rows": [...], "dropped": n}`. Entries that fail validation are counted, never raised.
"""

from __future__ import annotations

import json
import unicodedata
from typing import Any

import psycopg

from kata_core.jobs.queue import Job, store_output
from kata_core.scan.classify import match_taxonomy
from kata_core.scan.resolve import is_ignored, resolve_item
from kata_core.storage.taxonomy import (
    ensure_category,
    ensure_topic,
    find_category,
    list_visible_topics,
)

SOURCE_READ_NAME_MAX = 120
SOURCE_READ_MAX_CONCEPTS = 200
FORBIDDEN_CATEGORIES = frozenset({"Cc", "Cf", "Cs"})

Visible = list[tuple[int, str, str, bool]]


def source_read_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Resolve a `track.source_read` output to concept rows and rewrite the job output with them."""
    _extract_payload(job)
    entries, dropped = _valid_entries(output)
    visible: Visible = list_visible_topics(conn, job.user_id)
    rows: list[dict[str, Any]] = []
    seen: set[int] = set()
    for area, topic, name in entries:
        matched = _visible_topic(visible, area, topic)
        if matched is None:
            matched = _create_topic(conn, job.user_id, area, topic)
            visible = list_visible_topics(conn, job.user_id)
        topic_id, area_name, topic_name = matched
        item = resolve_item(conn, job.user_id, topic_id, name)
        concept_id = item.concept_id
        if concept_id is None or concept_id in seen or is_ignored(conn, job.user_id, concept_id):
            continue
        seen.add(concept_id)
        rows.append({"id": concept_id, "label": item.label, "topic": topic_name, "area": area_name})
    if store_output(conn, job.id, job.user_id, {"rows": rows, "dropped": dropped}) is None:
        raise LookupError(f"job {job.id} of user {job.user_id} is not leased")


def _extract_payload(job: Job) -> tuple[int, str]:
    """Read `{"track_id": n, "body": s}` from the job payload."""
    payload = json.loads(job.payload)
    track_id = payload.get("track_id") if isinstance(payload, dict) else None
    body = payload.get("body") if isinstance(payload, dict) else None
    if type(track_id) is not int or not isinstance(body, str):
        raise ValueError(f"job {job.id}: payload needs track_id and body")
    return track_id, body


def _valid_entries(output: dict[str, Any]) -> tuple[list[tuple[str, str, str]], int]:
    """Return the valid (area, topic, name) entries and the count of dropped ones.

    Only the first SOURCE_READ_MAX_CONCEPTS entries are read; the rest count as dropped.
    """
    raw = output.get("concepts")
    if not isinstance(raw, list):
        return [], 0
    read = raw[:SOURCE_READ_MAX_CONCEPTS]
    valid: list[tuple[str, str, str]] = []
    dropped = len(raw) - len(read)
    for entry in read:
        names = _entry_names(entry)
        if names is None:
            dropped += 1
        else:
            valid.append(names)
    return valid, dropped


def _entry_names(entry: object) -> tuple[str, str, str] | None:
    """Return the stripped (area, topic, name) of one entry, or None when any field is not a valid name."""
    if not isinstance(entry, dict):
        return None
    area, topic, name = (_clean_name(entry.get(key)) for key in ("area", "topic", "name"))
    if area is None or topic is None or name is None:
        return None
    return area, topic, name


def _clean_name(value: object) -> str | None:
    """Return the stripped string when it holds 1 to SOURCE_READ_NAME_MAX characters and no Cc, Cf or Cs one."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not 1 <= len(text) <= SOURCE_READ_NAME_MAX:
        return None
    if any(unicodedata.category(char) in FORBIDDEN_CATEGORIES for char in text):
        return None
    return text


def _visible_topic(visible: Visible, area: str, topic: str) -> tuple[int, str, str] | None:
    """Return (topic_id, area, topic) of the visible topic matching area and topic, ignoring case."""
    index = match_taxonomy([(category, label) for _, category, label, _ in visible], area, topic)
    if index is None:
        return None
    topic_id, category, label, _ = visible[index]
    return topic_id, category, label


def _create_topic(
    conn: psycopg.Connection[Any],
    user_id: int,
    area: str,
    topic: str,
) -> tuple[int, str, str]:
    """Create the area and a private topic for the owner when no visible topic matches."""
    match = find_category(conn, area)
    if match is None:
        category_id = ensure_category(conn, area)
        stored_area = area
    else:
        category_id, stored_area = match
    topic_id = ensure_topic(conn, category_id, topic, owner_user_id=user_id)
    return topic_id, stored_area, topic
