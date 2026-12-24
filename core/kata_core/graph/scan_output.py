"""Scan graph output hook: store one page's rows in the kg_ tables and queue their match jobs.

The worker posts `{rows, bad_lines, prompt_version, engine}` for a `scan.graph` job. `rows` are the
D10 rows that `kata_worker.scan_lines` parses, in file order, and `engine` is the model name. The
job payload carries the page as `{page_key, url, title, text}`.

A point whose quote is not on the page text is dropped and counted in `quote_missing`; its concept
stays. An edge end that is not a concept of this scan resolves by normalised name to a stored
concept, else the edge is dropped and counted in `edge_missing`. A row whose store raises ValueError
(a point or context naming a concept with no row in this scan, an empty name) is rolled back alone
and counted in `bad_lines`. A malformed output or job payload stores nothing.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import psycopg

from kata_core.config import load_config
from kata_core.graph.concepts import (
    canonical_concept_id,
    upsert_concept,
    upsert_edge,
    upsert_source,
    upsert_topic_path,
)
from kata_core.graph.contexts import upsert_context, upsert_mention
from kata_core.graph.normalise import norm
from kata_core.graph.points import upsert_point
from kata_core.jobs.queue import Job, enqueue, store_output

# The kind of the match job queued per stored concept. job_kinds re-exports it.
SCAN_MATCH_KIND = "scan.match"
PAYLOAD_KEYS = ("page_key", "url", "title", "text")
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


class ScanOutputTypeError(ValueError):
    """A scan graph output with the wrong shape or types: a ValueError, the hook contract."""


# Field name and accepted types per row kind. A list field holds strings only.
_ROW_FIELDS: dict[str, dict[str, tuple[type, ...]]] = {
    "topic": {"path": (list,)},
    "concept": {"name": (str,), "topic": (list,)},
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


@dataclass
class _Scan:
    """What one scan stores: the owner, its source, the model, the page text and the running counts."""

    user_id: int
    source_id: int
    model: str
    prompt_version: str
    page_norm: str
    concepts: dict[str, int] = field(default_factory=dict)
    counts: dict[str, int] = field(default_factory=lambda: dict.fromkeys(COUNT_KEYS, 0))
    quote_missing: int = 0
    edge_missing: int = 0


def scan_graph_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Store the rows of a `scan.graph` output and rewrite the job output with the counts.

    Raises ValueError when the payload or the output has a malformed shape or a name with nothing to
    compare. Raises LookupError when the job is not leased by its user. Nothing is stored then.
    """
    page = _page(job)
    rows, bad_lines, engine, prompt_version = _checked_output(output)
    match_limit = _part_match_limit(page, int(load_config().get("scan", "max_match_jobs_per_scan")))
    with conn.transaction():
        conn.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s, %s))",
            (f"{SCAN_LOCK_KEY_PREFIX}{job.user_id}", LOCK_KEY_SEED),
        )
        source_id = upsert_source(conn, job.user_id, page["page_key"], page["url"], page["title"])
        scan = _Scan(
            user_id=job.user_id,
            source_id=source_id,
            model=engine,
            prompt_version=prompt_version,
            page_norm=norm(page["text"]),
        )
        for row in rows:
            if not _store_row(conn, scan, row):
                bad_lines += 1
        # one match job per concept this scan stored, at most match_limit new ones per scan; a
        # concept whose match job is queued, leased or done keeps that one, so a rescan adds no copy
        # and judges no pair again
        match_job_ids: list[int] = []
        for concept_id in scan.concepts.values():
            if len(match_job_ids) == match_limit:
                break
            payload = _match_payload(concept_id)
            if not _match_scheduled(conn, job.user_id, payload):
                match_job_ids.append(enqueue(conn, job.user_id, payload, kind=SCAN_MATCH_KIND))
        result = {
            "counts": scan.counts,
            "quote_missing": scan.quote_missing,
            "edge_missing": scan.edge_missing,
            "bad_lines": bad_lines,
            "prompt_version": prompt_version,
            "source_id": source_id,
            "page_key": page["page_key"],
            "match_job_ids": match_job_ids,
        }
        if store_output(conn, job.id, job.user_id, result) is None:
            raise LookupError(f"job {job.id} of user {job.user_id} is not leased")


def _store_row(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> bool:
    """Store one row in its own savepoint. Returns False when it raised ValueError: that row is rolled back alone."""
    try:
        with conn.transaction():
            _STORE[row["kind"]](conn, scan, row)
    except ValueError:
        return False
    return True


def _part_match_limit(page: dict[str, Any], max_match_jobs: int) -> int:
    """This job's share of the page's match-job limit. Parts of one page split it by index, the first parts taking the remainder."""
    part = page.get("part")
    if part is None:
        return max_match_jobs
    index = part.get("index") if isinstance(part, dict) else None
    total = part.get("total") if isinstance(part, dict) else None
    if type(index) is not int or type(total) is not int or not 0 <= index < total:
        raise ValueError(f"scan graph job part needs integers 0 <= index < total, got {part!r}")
    return max_match_jobs // total + (1 if index < max_match_jobs % total else 0)


def _match_payload(concept_id: int) -> str:
    """The payload of the scan.match job for one concept, as the worker reads it."""
    return json.dumps({"concept_id": concept_id})


def _match_scheduled(conn: psycopg.Connection[Any], user_id: int, payload: str) -> bool:
    """True when a scan.match job with this payload is queued, leased or done for the user."""
    row = conn.execute(
        "SELECT 1 FROM jobs WHERE user_id = %s AND kind = %s AND payload = %s "
        "AND status IN ('queued', 'leased', 'done') LIMIT 1",
        (user_id, SCAN_MATCH_KIND, payload),
    ).fetchone()
    return row is not None


def _page(job: Job) -> dict[str, Any]:
    payload = json.loads(job.payload)
    if not isinstance(payload, dict) or not all(
        isinstance(payload.get(k), str) for k in PAYLOAD_KEYS
    ):
        raise ValueError(f"job {job.id}: payload needs page_key, url, title and text as strings")
    return payload


def _checked_output(output: dict[str, Any]) -> tuple[list[dict[str, Any]], int, str, str]:
    rows = output.get("rows")
    if not isinstance(rows, list):
        raise ScanOutputTypeError("scan graph output rows must be a list")
    bad_lines = output.get("bad_lines")
    if not isinstance(bad_lines, int) or isinstance(bad_lines, bool) or bad_lines < 0:
        raise ValueError("scan graph output bad_lines must be a count of 0 or more")
    engine = output.get("engine")
    prompt_version = output.get("prompt_version")
    if not isinstance(engine, str) or not isinstance(prompt_version, str):
        raise ScanOutputTypeError("scan graph output needs engine and prompt_version as strings")
    for row in rows:
        _check_row(row)
    return rows, bad_lines, engine, prompt_version


def _check_row(row: object) -> None:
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


def _valid(value: object, types: tuple[type, ...]) -> bool:
    if not isinstance(value, types):
        return False
    return not isinstance(value, list) or all(isinstance(item, str) for item in value)


def _store_topic(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    upsert_topic_path(conn, row["path"])
    scan.counts["topics"] += 1


def _store_concept(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    topic_id = upsert_topic_path(conn, row["topic"])
    concept_id = upsert_concept(
        conn, row["name"], topic_id, scan.model, scan.prompt_version, scan.source_id
    )
    scan.concepts[norm(row["name"])] = concept_id
    scan.counts["concepts"] += 1


def _store_point(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    if not _quote_on_page(row["quote"], scan):
        scan.quote_missing += 1
        return
    concept_id = _scan_concept(scan, row["concept"])
    upsert_point(
        conn, scan.user_id, concept_id, row, scan.source_id, scan.model, scan.prompt_version
    )
    scan.counts["points"] += 1


def _store_context(conn: psycopg.Connection[Any], scan: _Scan, row: dict[str, Any]) -> None:
    concept_id = _scan_concept(scan, row["concept"]) if row["concept"] is not None else None
    topic_id = None
    if concept_id is None and row["topic"] is not None:
        topic_id = upsert_topic_path(conn, row["topic"])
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


def _quote_on_page(quote: str, scan: _Scan) -> bool:
    """True when the normalised quote is a substring of the normalised page text."""
    norm_quote = norm(quote)
    return bool(norm_quote) and norm_quote in scan.page_norm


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
    row = conn.execute(
        "SELECT id FROM kg_concepts WHERE norm_name = %s ORDER BY id LIMIT 1", (norm(name),)
    ).fetchone()
    if row is None:
        return None
    return canonical_concept_id(conn, int(row[0]))
