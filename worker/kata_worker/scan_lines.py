"""Parse the scan output format (D10): one tagged line per item, turned into JSON-ready rows.

Pure: no I/O and no kata_core import. A malformed line is dropped and counted in bad_lines;
syntax never fails a job. Prose lines and code fences are skipped without being counted.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TypedDict

from kata_worker.json_repair import FENCE

Row = dict[str, object]

LEVELS = ("core", "detail")
TYPES = ("recall", "why", "apply", "compare")
RELATIONS = ("part of", "requires", "example of", "related")
SCOPES = ("public", "private")
DEFAULT_TYPE = "recall"
DEFAULT_SCOPE = "private"
POINT_KEYS = ("type", "claim", "scope")
CONTEXT_KEYS = ("scope",)


class ScanParse(TypedDict):
    """The parsed page: rows in file order, and how many lines were dropped."""

    rows: list[Row]
    bad_lines: int


class _BadLine(Exception):
    """Internal: the current line is malformed. The caller counts it and drops the line."""


@dataclass
class _Scan:
    """Parser state carried from one line to the next."""

    topic: list[str] | None = None
    concept: str | None = None
    rows: list[Row] = field(default_factory=list)
    bad_lines: int = 0


def _fields(body: str) -> list[str]:
    """Split a body on `|`, strip each field, and reject any empty field."""
    parts = [part.strip() for part in body.split("|")]
    if "" in parts:
        raise _BadLine
    return parts


def _keyed(part: str, allowed: tuple[str, ...]) -> tuple[str, str]:
    """Split a `key: value` trailing field. The key must be allowed and the value non-empty."""
    key, sep, value = part.partition(":")
    key = key.strip()
    value = value.strip()
    if not sep or key not in allowed or value == "":
        raise _BadLine
    return key, value


def _scope(value: str) -> str:
    """A known scope is kept; a missing or unknown scope means private."""
    return value if value in SCOPES else DEFAULT_SCOPE


def _topic(body: str, state: _Scan) -> Row:
    path = [segment.strip() for segment in body.split(">")]
    if "" in path:
        raise _BadLine
    state.topic = path
    state.concept = None
    return {"kind": "topic", "path": path}


def _concept(body: str, state: _Scan) -> Row:
    parts = _fields(body)
    if len(parts) > 2:
        raise _BadLine
    aliases: list[str] = []
    if len(parts) == 2:
        label, _, values = parts[1].partition(":")
        if label.strip() != "alias":
            raise _BadLine
        aliases = [alias.strip() for alias in values.split(",")]
        if "" in aliases:
            raise _BadLine
    name = parts[0]
    state.concept = name
    return {"kind": "concept", "name": name, "aliases": aliases, "topic": state.topic}


def _point(body: str, state: _Scan) -> Row:
    if state.concept is None:
        raise _BadLine
    parts = _fields(body)
    if len(parts) < 4:
        raise _BadLine
    question, answer, quote, level = parts[:4]
    if level not in LEVELS:
        raise _BadLine
    point_type = DEFAULT_TYPE
    claim_source: str | None = None
    scope = DEFAULT_SCOPE
    seen: set[str] = set()
    for part in parts[4:]:
        key, value = _keyed(part, POINT_KEYS)
        if key in seen:
            raise _BadLine
        seen.add(key)
        if key == "type":
            if value not in TYPES:
                raise _BadLine
            point_type = value
        elif key == "claim":
            claim_source = value
        else:
            scope = _scope(value)
    return {
        "kind": "point",
        "concept": state.concept,
        "question": question,
        "answer": answer,
        "quote": quote,
        "level": level,
        "type": point_type,
        "claim_source": claim_source,
        "scope": scope,
    }


def _context(body: str, state: _Scan) -> Row:
    parts = _fields(body)
    if len(parts) > 2:
        raise _BadLine
    scope = DEFAULT_SCOPE
    if len(parts) == 2:
        _, value = _keyed(parts[1], CONTEXT_KEYS)
        scope = _scope(value)
    return {
        "kind": "context",
        "text": parts[0],
        "concept": state.concept,
        "topic": state.topic,
        "scope": scope,
    }


def _mentioned(body: str, _state: _Scan) -> Row:
    parts = _fields(body)
    if len(parts) != 1:
        raise _BadLine
    return {"kind": "mentioned", "name": parts[0]}


def _edge(body: str, _state: _Scan) -> Row:
    parts = _fields(body)
    if len(parts) != 3 or parts[1] not in RELATIONS:
        raise _BadLine
    return {"kind": "edge", "from": parts[0], "relation": parts[1], "to": parts[2]}


HANDLERS: dict[str, Callable[[str, _Scan], Row]] = {
    "TOPIC": _topic,
    "CONCEPT": _concept,
    "POINT": _point,
    "CONTEXT": _context,
    "MENTIONED": _mentioned,
    "EDGE": _edge,
}


def parse_scan(text: str) -> ScanParse:
    """Parse the model's line-format output. Unknown or prose lines are skipped, not counted."""
    state = _Scan()
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith(FENCE):
            continue
        tag, sep, body = line.partition(":")
        handler = HANDLERS.get(tag.strip())
        if handler is None or not sep:
            continue
        try:
            row = handler(body, state)
        except _BadLine:
            state.bad_lines += 1
            continue
        state.rows.append(row)
    return {"rows": state.rows, "bad_lines": state.bad_lines}
