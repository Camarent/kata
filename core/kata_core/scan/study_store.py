"""Store the study rows of a scan.extract part: the rows of each block, mapped to its output concepts.

The worker names a concept in its rows by word or label. A row is stored only when its concept is an
output concept of its block. A point of a concept the owner has not picked yet (conceptId None) is not
stored and is counted in `points_waiting`; an edge with an end that waits for the pick or is ignored is
dropped and counted in `edges_dropped`; a row naming no output concept is dropped. The stored rows go
to `store_scan_rows`, which quote-checks each point against its block text, resolves edge ends and queues
the match jobs. The caller holds the user's scan lock.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import psycopg

from kata_core.graph.normalise import norm
from kata_core.graph.scan_rows import store_scan_rows


@dataclass(frozen=True, slots=True)
class BlockRows:
    """One block of a part: its text (the quote check runs on it), its output concepts and its rows."""

    text: str
    concepts: list[dict[str, Any]]
    rows: list[dict[str, Any]]


@dataclass(slots=True)
class StudyTotals:
    """Counts of every block of a part, summed. `match_job_ids` holds the jobs queued by this part."""

    points_waiting: int = 0
    quote_missing: int = 0
    edge_missing: int = 0
    edges_dropped: int = 0
    bad_lines: int = 0
    match_job_ids: list[int] = field(default_factory=list)


def store_study_rows(
    conn: psycopg.Connection[Any],
    user_id: int,
    page: dict[str, Any],
    blocks: list[BlockRows],
    *,
    topic_path: list[str],
    model: str,
    prompt_version: str,
    match_limit: int,
) -> StudyTotals:
    """Store the rows of every block of one part. `page` holds page_key, url and title. At most
    `match_limit` match jobs are queued by this part."""
    totals = StudyTotals()
    ignored = _ignored_names(conn, user_id)
    for block in blocks:
        rows, waiting, dropped = _block_rows(block, topic_path, ignored)
        totals.points_waiting += waiting
        totals.edges_dropped += dropped
        stored = store_scan_rows(
            conn,
            user_id,
            {**page, "text": block.text},
            rows,
            model=model,
            prompt_version=prompt_version,
            match_limit=max(0, match_limit - len(totals.match_job_ids)),
        )
        totals.quote_missing += stored.quote_missing
        totals.edge_missing += stored.edge_missing
        totals.bad_lines += stored.bad_lines
        totals.match_job_ids.extend(stored.match_job_ids)
    return totals


def _block_rows(
    block: BlockRows, topic_path: list[str], ignored: set[str]
) -> tuple[list[dict[str, Any]], int, int]:
    """Rows to store for one block, the count of its points waiting for the owner's pick, and the count
    of its edges dropped. Every output concept with an id gets a concept row first, so each stored row
    finds its concept."""
    by_name = _concepts_by_name(block.concepts)
    rows: list[dict[str, Any]] = [
        {
            "kind": "concept",
            "id": concept["conceptId"],
            "name": _label(concept),
            "topic": topic_path,
        }
        for concept in block.concepts
        if concept["conceptId"] is not None
    ]
    waiting = 0
    dropped = 0
    for row in block.rows:
        kind = row.get("kind")
        mapper = _ROW_MAPPERS.get(kind) if isinstance(kind, str) else None
        if mapper is None:
            continue
        stored, waits = mapper(row, by_name, ignored, topic_path)
        waiting += waits
        if stored is not None:
            rows.append(stored)
        elif kind == "edge":
            dropped += 1
    return rows, waiting, dropped


def _map_mentioned(
    row: dict[str, Any],
    by_name: dict[str, dict[str, Any]],
    ignored: set[str],
    topic_path: list[str],
) -> tuple[dict[str, Any] | None, int]:
    """A mentioned row is stored as it is."""
    return row, 0


def _map_edge(
    row: dict[str, Any],
    by_name: dict[str, dict[str, Any]],
    ignored: set[str],
    topic_path: list[str],
) -> tuple[dict[str, Any] | None, int]:
    """An edge row with both ends resolved; None when an end waits for the owner's pick or is ignored."""
    ends = [_edge_end(by_name, ignored, row[key]) for key in ("from", "to")]
    if any(end is None for end in ends):
        return None, 0
    return {**row, "from": ends[0], "to": ends[1]}, 0


def _map_point(
    row: dict[str, Any],
    by_name: dict[str, dict[str, Any]],
    ignored: set[str],
    topic_path: list[str],
) -> tuple[dict[str, Any] | None, int]:
    """A point row under its resolved concept; a point whose concept waits for the owner's pick is
    counted as waiting and not stored."""
    target = by_name.get(norm(row["concept"]))
    if target is None:
        return None, 0
    if target["conceptId"] is None:
        return None, 1
    return {**row, "concept": _label(target)}, 0


def _map_context(
    row: dict[str, Any],
    by_name: dict[str, dict[str, Any]],
    ignored: set[str],
    topic_path: list[str],
) -> tuple[dict[str, Any] | None, int]:
    """A context row on the topic when it names no concept, else under its resolved concept."""
    if row.get("concept") is None:
        return {**row, "topic": topic_path}, 0
    target = by_name.get(norm(row["concept"]))
    if target is None or target["conceptId"] is None:
        return None, 0
    return {**row, "concept": _label(target)}, 0


_ROW_MAPPERS: dict[str, Callable[..., tuple[dict[str, Any] | None, int]]] = {
    "mentioned": _map_mentioned,
    "edge": _map_edge,
    "point": _map_point,
    "context": _map_context,
}


def _concepts_by_name(concepts: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Index the output concepts by the normalised word and label. The first concept of a key wins."""
    by_name: dict[str, dict[str, Any]] = {}
    for concept in concepts:
        for key in (concept.get("word"), concept.get("label")):
            if isinstance(key, str) and key:
                by_name.setdefault(norm(key), concept)
    return by_name


def _ignored_names(conn: psycopg.Connection[Any], user_id: int) -> set[str]:
    """Normalised labels of the concepts this user ignores. store_scan_rows resolves an edge end by name
    across all stored concepts, so an edge end with one of these names is dropped here (C6)."""
    rows = conn.execute(
        "SELECT c.label FROM concept_ignored i JOIN concepts c ON c.id = i.concept_id "
        "WHERE i.user_id = %s",
        (user_id,),
    ).fetchall()
    return {norm(str(row[0])) for row in rows}


def _edge_end(by_name: dict[str, dict[str, Any]], ignored: set[str], name: str) -> str | None:
    """The label an edge end is stored under; None when its concept is waiting for the owner's pick or
    the user ignores it. A name that is no output concept stays as it is: store_scan_rows resolves it
    or counts it missing."""
    if norm(name) in ignored:
        return None
    target = by_name.get(norm(name))
    if target is None:
        return name
    if target["conceptId"] is None:
        return None
    return _label(target)


def _label(concept: dict[str, Any]) -> str:
    """The name a concept row is stored under: its label, its word when it has none."""
    label = concept.get("label")
    return label if isinstance(label, str) and label else str(concept["word"])
