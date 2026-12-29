"""Scan row storage: store one page's rows in the kg_ tables and queue their match jobs.

`store_scan_rows` takes rows already checked by `check_row`, in file order. A point whose quote is
not on the page text is dropped and counted in `quote_missing`; its concept stays. An edge end that
is not a concept of this scan resolves by normalised name to a stored concept, else the edge is
dropped and counted in `edge_missing`. A row whose store raises ValueError (a point or context naming
a concept with no row in this scan, an empty name) is rolled back alone and counted in `bad_lines`.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import psycopg

from kata_core.graph.concepts import upsert_edge, upsert_source
from kata_core.graph.contexts import upsert_context, upsert_mention
from kata_core.graph.identity import (
    canonical_id,
    concept_id_by_norm_name,
    ensure_concept,
    ensure_topic_path,
)
from kata_core.graph.normalise import norm
from kata_core.graph.points import upsert_point
from kata_core.jobs.queue import enqueue, scheduled_job

# The kind of the match job queued per stored concept. job_kinds re-exports it.
SCAN_MATCH_KIND = "scan.match"
POINT_LEVELS = ("core", "detail")
# Edge relation in the D10 line format mapped to the kg_edges kind (CHECK in migration 0033).
EDGE_KINDS = {
    "part of": "part_of",
    "requires": "requires",
    "example of": "example_of",
    "related": "related",
}
COUNT_KEYS = ("topics", "concepts", "points", "contexts", "mentions", "edges")
# Per-user transaction advisory lock: parts of one page store under it, one at a time.
SCAN_LOCK_KEY_PREFIX = "scan_graph_user:"
LOCK_KEY_SEED = 0
_NONE = type(None)


# Field name and accepted types per row kind. A list field holds strings only.
_ROW_FIELDS: dict[str, dict[str, tuple[type, ...]]] = {
    "topic": {"path": (list,)},
    "concept": {"name": (str,), "topic": (list,), "id": (int, _NONE)},
    "point": {
        "concept": (str,),
        "question": (str,),
        "answer": (str,),
        "quote": (str,),
        "level": (str,),
        "type": (str,),
        "claim_source": (str, _NONE),
        "scope": (str,),
    },
    "context": {"text": (str,), "concept": (str, _NONE), "topic": (list, _NONE), "scope": (str,)},
    "mentioned": {"name": (str,)},
    "edge": {"from": (str,), "relation": (str,), "to": (str,)},
}


@dataclass(frozen=True, slots=True)
class ScanRowsResult:
    """What `store_scan_rows` stored: the source id, the counts, the misses and the queued match jobs."""

    source_id: int
    counts: dict[str, int]
    quote_missing: int
    edge_missing: int
    bad_lines: int
    match_job_ids: list[int]


@dataclass
class _Scan:
    """What one scan stores: the owner, its source, the model, the page text and the running counts."""

    user_id: int
    source_id: int
    model: str
    prompt_version: str
    page_text: str
    topic_id: int | None = None
    concepts: dict[str, int] = field(default_factory=dict)
    counts: dict[str, int] = field(default_factory=lambda: dict.fromkeys(COUNT_KEYS, 0))
    quote_missing: int = 0
    edge_missing: int = 0


def check_row(row: object) -> None:
    """Raise ValueError when a row has an unknown kind or a field of the wrong type or value."""
    kind = row.get("kind") if isinstance(row, dict) else None
    fields = _ROW_FIELDS.get(kind) if isinstance(kind, str) else None
    if not isinstance(row, dict) or fields is None:
        raise ValueError(f"scan graph row kind {kind!r} is not one of {sorted(_ROW_FIELDS)}")
    for key, types in fields.items():
        if not _valid(row.get(key), types):
            raise ValueError(f"scan graph {kind} row field {key!r} has the wrong type")
    if kind == "point" and row["level"] not in POINT_LEVELS:
        raise ValueError(f"scan graph point level {row['level']!r} is not one of {POINT_LEVELS}")
    if kind == "edge" and row["relation"] not in EDGE_KINDS:
        raise ValueError(
            f"scan graph edge relation {row['relation']!r} is not one of {sorted(EDGE_KINDS)}"
        )


def quote_on_text(quote: str, text: str) -> bool:
    """True when the normalised quote is a substring of the normalised text (a page or one block of it)."""
    norm_quote = norm(quote)
    return bool(norm_quote) and norm_quote in norm(text)


def part_match_limit(page: dict[str, Any], max_match_jobs: int) -> int:
    """This job's share of the page's match-job limit. Parts of one page split it by index, the first parts taking the remainder."""
    part = page.get("part")
    if part is None:
        return max_match_jobs
    index = part.get("index") if isinstance(part, dict) else None
    total = part.get("total") if isinstance(part, dict) else None
    if type(index) is not int or type(total) is not int or not 0 <= index < total:
        raise ValueError(f"scan graph job part needs integers 0 <= index < total, got {part!r}")
    return max_match_jobs // total + (1 if index < max_match_jobs % total else 0)


def lock_user_scan(conn: psycopg.Connection[Any], user_id: int) -> None:
    """Take the user's scan advisory lock until the open transaction ends. Call it before any concept
    is resolved: parts of one page take it in the same order, so they never wait on each other."""
    conn.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended(%s, %s))",
        (f"{SCAN_LOCK_KEY_PREFIX}{user_id}", LOCK_KEY_SEED),
    )


def store_scan_rows(
    conn: psycopg.Connection[Any],
    user_id: int,
    page: dict[str, Any],
    rows: list[dict[str, Any]],
    *,
    model: str,
    prompt_version: str,
    match_limit: int,
    topic_id: int | None = None,
) -> ScanRowsResult:
    """Store the checked rows of one page under the user's lock and queue their match jobs.

    `topic_id` is the topic the page was scanned into: when given, concept and topic-less context
    rows land on it and no row creates or looks up a topic by name. The caller opens the transaction:
    the lock is taken first and held until it ends. Each row is stored in its own savepoint.
    """
    lock_user_scan(conn, user_id)
    source_id = upsert_source(conn, user_id, page["page_key"], page["url"], page["title"])
    scan = _Scan(
        user_id=user_id,
        source_id=source_id,
        model=model,
        prompt_version=prompt_version,
        page_text=page["text"],
        topic_id=topic_id,
    )
    bad_lines = 0
    for row in rows:
        if not _store_row(conn, scan, row):
            bad_lines += 1
    match_job_ids = _queue_match_jobs(conn, user_id, scan, match_limit)
    return ScanRowsResult(
        source_id=source_id,
        counts=scan.counts,
        quote_missing=scan.quote_missing,
        edge_missing=scan.edge_missing,
        bad_lines=bad_lines,
        match_job_ids=match_job_ids,
    )


def _queue_match_jobs(
    conn: psycopg.Connection[Any], user_id: int, scan: _Scan, match_limit: int
) -> list[int]:
    """One match job per concept this scan stored, at most match_limit new ones per scan; a
    concept whose match job is queued, leased or done keeps that one, so a rescan adds no copy
    and judges no pair again."""
    match_job_ids: list[int] = []
    for concept_id in scan.concepts.values():
        if len(match_job_ids) == match_limit:
            break
        payload = _match_payload(concept_id)
        if scheduled_job(conn, user_id, payload, SCAN_MATCH_KIND) is None:
            match_job_ids.append(enqueue(conn, user_id, payload, kind=SCAN_MATCH_KIND))
    return match_job_ids


def _match_payload(concept_id: int) -> str:
    """The payload of the scan.match job for one concept, as the worker reads it."""
    return json.dumps({"concept_id": concept_id})


def _valid(value: object, types: tuple[type, ...]) -> bool:
    if isinstance(value, bool):
        # bool is an int in Python; no row field takes a bool, so True or False is a wrong type.
        return False
    if not isinstance(value, types):
        return False
    return not isinstance(value, list) or all(isinstance(item, str) for item in value)


def _store_row(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> bool:
    """Store one row in its own savepoint. Returns False when it raised ValueError: that row is rolled back alone."""
    try:
        with conn.transaction():
            _STORE[row["kind"]](conn, scan, row)
    except ValueError:
        return False
    return True


def _store_topic(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    ensure_topic_path(conn, row["path"])
    scan.counts["topics"] += 1


def _row_topic(conn: psycopg.Connection[Any], scan: _Scan, path: list[str] | None) -> int | None:
    """The topic a row lands on: the scan's payload topic when it has one, else the topic its path
    names (created if missing), else None."""
    if scan.topic_id is not None:
        return scan.topic_id
    return ensure_topic_path(conn, path) if path is not None else None


def _store_concept(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    topic_id = _row_topic(conn, scan, row["topic"])
    if topic_id is None:
        raise ValueError("scan graph concept row names no topic")
    concept_id = ensure_concept(
        conn,
        row["name"],
        topic_id,
        scan.model,
        scan.prompt_version,
        scan.source_id,
        page_concept_id=row.get("id"),
        user_id=scan.user_id,
    )
    scan.concepts[norm(row["name"])] = canonical_id(conn, scan.user_id, concept_id)
    scan.counts["concepts"] += 1


def _store_point(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    if not quote_on_text(row["quote"], scan.page_text):
        scan.quote_missing += 1
        return
    concept_id = _scan_concept(scan, row["concept"])
    upsert_point(
        conn, scan.user_id, concept_id, row, scan.source_id, scan.model, scan.prompt_version
    )
    scan.counts["points"] += 1


def _store_context(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    concept_id = _scan_concept(scan, row["concept"]) if row["concept"] is not None else None
    topic_id = _row_topic(conn, scan, row["topic"]) if concept_id is None else None
    upsert_context(conn, scan.user_id, row, concept_id, topic_id, scan.source_id)
    scan.counts["contexts"] += 1


def _store_mentioned(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    upsert_mention(conn, scan.source_id, row["name"])
    scan.counts["mentions"] += 1


def _store_edge(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    from_id = _edge_end(conn, scan, row["from"])
    to_id = _edge_end(conn, scan, row["to"])
    if from_id is None or to_id is None:
        scan.edge_missing += 1
        return
    if upsert_edge(conn, from_id, to_id, EDGE_KINDS[row["relation"]], scan.source_id) is not None:
        scan.counts["edges"] += 1


_STORE: dict[str, Callable[[psycopg.Connection[Any], _Scan, dict[str, Any]], None]] = {
    "topic": _store_topic,
    "concept": _store_concept,
    "point": _store_point,
    "context": _store_context,
    "mentioned": _store_mentioned,
    "edge": _store_edge,
}


def _scan_concept(scan: _Scan, name: str) -> int:
    """Return the id of the concept row this scan stored for `name`. Raises ValueError when there is none."""
    concept_id = scan.concepts.get(norm(name))
    if concept_id is None:
        raise ValueError(f"scan graph row names concept {name!r} with no concept row in this scan")
    return concept_id


def _edge_end(conn: psycopg.Connection[Any], scan: _Scan, name: str) -> int | None:
    """Return the canonical concept id for an edge end: this scan first, then a stored concept by norm name."""
    concept_id = scan.concepts.get(norm(name))
    if concept_id is not None:
        return concept_id
    stored_id = concept_id_by_norm_name(conn, norm(name), user_id=scan.user_id)
    if stored_id is None:
        return None
    return canonical_id(conn, scan.user_id, stored_id)
