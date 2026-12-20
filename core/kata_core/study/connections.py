"""Connection anchors: the known concepts that best support a target concept.

Pure functions only: no store, no clock, no I/O. The caller passes the edges and the known states it
has already loaded.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

# How many anchors one call returns.
ANCHOR_LIMIT = 2

# How many edges away from the target an anchor may sit.
MAX_HOPS = 2

# Edge kinds, best first. A lower rank wins.
KIND_RANK: dict[str, int] = {
    "requires": 0,
    "part_of": 1,
    "example_of": 2,
    "related": 3,
}

# Known states that count as known, best first. "learning" is not in this table, so it never
# becomes an anchor.
STATE_RANK: dict[str, int] = {
    "built": 0,
    "confirmed": 1,
    "provisional": 2,
}


@dataclass(frozen=True, slots=True)
class Edge:
    """One link between two concepts. `kind` is a key of `KIND_RANK`."""

    source: str
    target: str
    kind: str


@dataclass(frozen=True, slots=True)
class KnownState:
    """The state of one concept for the user. `state` is a key of `STATE_RANK` or "learning"."""

    concept: str
    state: str
    confidence: float


def _neighbours(edges: Sequence[Edge]) -> dict[str, list[tuple[str, int]]]:
    """Map each concept to its adjacent concepts and the rank of the connecting edge.

    Links are read in both directions: an anchor supports the target whichever way the edge points.
    """
    adjacent: dict[str, list[tuple[str, int]]] = {}
    for edge in edges:
        if edge.kind not in KIND_RANK:
            raise ValueError(f"unknown edge kind: {edge.kind!r}")
        rank = KIND_RANK[edge.kind]
        adjacent.setdefault(edge.source, []).append((edge.target, rank))
        adjacent.setdefault(edge.target, []).append((edge.source, rank))
    return adjacent


def _reach(target: str, adjacent: dict[str, list[tuple[str, int]]]) -> dict[str, int]:
    """Return each concept within `MAX_HOPS` of `target` with its best connecting edge rank."""
    best: dict[str, int] = {}
    frontier: dict[str, int] = {target: -1}
    seen = {target}
    for _ in range(MAX_HOPS):
        next_frontier: dict[str, int] = {}
        for node in frontier:
            for other, rank in adjacent.get(node, ()):
                if other in seen:
                    continue
                if other not in next_frontier or rank < next_frontier[other]:
                    next_frontier[other] = rank
        for other, rank in next_frontier.items():
            seen.add(other)
            best[other] = rank
        frontier = next_frontier
    return best


def anchors(target: str, edges: Sequence[Edge], known: Sequence[KnownState]) -> list[str]:
    """Return up to `ANCHOR_LIMIT` known concepts that support `target`, best first.

    Only concepts with a known state in `STATE_RANK` are candidates, and only when they sit within
    `MAX_HOPS` edges of `target`. Ranking: edge kind (`KIND_RANK`), then known state
    (`STATE_RANK`), then higher confidence, then name so the order is stable. Raises ValueError for
    an unknown edge kind.
    """
    reach = _reach(target, _neighbours(edges))
    best_state: dict[str, KnownState] = {}
    for item in known:
        if item.state not in STATE_RANK or item.concept not in reach:
            continue
        current = best_state.get(item.concept)
        if current is None or item.confidence > current.confidence:
            best_state[item.concept] = item

    def sort_key(concept: str) -> tuple[int, int, float, str]:
        item = best_state[concept]
        return (
            reach[concept],
            STATE_RANK[item.state],
            -item.confidence,
            concept,
        )

    ranked = sorted(best_state, key=sort_key)
    return ranked[:ANCHOR_LIMIT]
