"""Parse the scan output format (D10): one tagged line per item, turned into JSON-ready rows.

Pure: no I/O and no kata_core import. A malformed line is dropped and counted in bad_lines;
syntax never fails a job. Prose lines and code fences are skipped without being counted.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TypedDict

from kata_worker.reply_lines import PIPE, BadLine, require_fields, split_fields, tagged_lines

Row = dict[str, object]

LEVELS = ("core", "detail")
TYPES = ("recall", "why", "apply", "compare")
RELATIONS = ("part of", "requires", "example of", "related")
RELATION_ALIASES = {"related to": "related"}
QUOTE_LABEL = "quote:"
SCOPES = ("public", "private")
DEFAULT_TYPE = "recall"
DEFAULT_SCOPE = "private"
POINT_KEYS = ("type", "claim", "scope")
CONTEXT_KEYS = ("scope",)


class ScanParse(TypedDict):
    """The parsed page: rows in file order, and how many lines were dropped."""

    rows: list[Row]
    bad_lines: int


@dataclass
class _Scan:
    """Parser state carried from one line to the next."""

    topic: list[str] | None = None
    concept: str | None = None
    rows: list[Row] = field(default_factory=list)
    bad_lines: int = 0


def _keyed(part: str, allowed: tuple[str, ...]) -> tuple[str, str]:
    """Split a `key: value` trailing field. The key must be allowed and the value non-empty."""
    key, sep, value = part.partition(":")
    key = key.strip()
    value = value.strip()
    if not sep or key not in allowed or value == "":
        raise BadLine
    return key, value


def _unlabelled(quote: str) -> str:
    """Drop a leading `quote:` label the model may write before the copied text. An empty quote is bad."""
    if quote.lower().startswith(QUOTE_LABEL):
        quote = quote[len(QUOTE_LABEL) :].strip()
    if quote == "":
        raise BadLine
    return quote


def _scope(value: str) -> str:
    """A known scope is kept; a missing or unknown scope means private."""
    return value if value in SCOPES else DEFAULT_SCOPE


def _topic(body: str, state: _Scan) -> Row:
    path = [segment.strip() for segment in body.split(">")]
    if "" in path:
        raise BadLine
    state.topic = path
    state.concept = None
    return {"kind": "topic", "path": path}


def _concept(body: str, state: _Scan) -> Row:
    name = require_fields(body, 1, PIPE)[0]
    state.concept = name
    return {"kind": "concept", "name": name, "topic": state.topic}


def parse_point(body: str, concept: str | None) -> Row:
    """Parse the body of a POINT line under `concept`; raise BadLine when there is no concept or a field is bad."""
    if concept is None:
        raise BadLine
    parts = split_fields(body, PIPE)
    if len(parts) < 4 or "" in parts:
        raise BadLine
    question, answer, quote, level = parts[:4]
    level = level.lower()
    if level not in LEVELS:
        raise BadLine
    quote = _unlabelled(quote)
    point_type = DEFAULT_TYPE
    claim_source: str | None = None
    scope = DEFAULT_SCOPE
    seen: set[str] = set()
    for part in parts[4:]:
        key, value = _keyed(part, POINT_KEYS)
        if key in seen:
            raise BadLine
        seen.add(key)
        if key == "type":
            if value not in TYPES:
                raise BadLine
            point_type = value
        elif key == "claim":
            claim_source = value
        else:
            scope = _scope(value)
    return {
        "kind": "point",
        "concept": concept,
        "question": question,
        "answer": answer,
        "quote": quote,
        "level": level,
        "type": point_type,
        "claim_source": claim_source,
        "scope": scope,
    }


def parse_context(body: str, concept: str | None, topic: list[str] | None) -> Row:
    """Parse the body of a CONTEXT line under `concept` and `topic`; raise BadLine on a bad field."""
    parts = split_fields(body, PIPE)
    if len(parts) > 2 or "" in parts:
        raise BadLine
    scope = DEFAULT_SCOPE
    if len(parts) == 2:
        _, value = _keyed(parts[1], CONTEXT_KEYS)
        scope = _scope(value)
    return {
        "kind": "context",
        "text": parts[0],
        "concept": concept,
        "topic": topic,
        "scope": scope,
    }


def parse_mentioned(body: str) -> Row:
    """Parse the body of a MENTIONED line; raise BadLine when the name is empty."""
    return {"kind": "mentioned", "name": require_fields(body, 1, PIPE)[0]}


def parse_edge(body: str) -> Row:
    """Parse the body of an EDGE line `from | relation | to`; raise BadLine on a bad field or relation."""
    parts = require_fields(body, 3, PIPE)
    relation = RELATION_ALIASES.get(parts[1], parts[1])
    if relation not in RELATIONS:
        raise BadLine
    return {"kind": "edge", "from": parts[0], "relation": relation, "to": parts[2]}


HANDLERS: dict[str, Callable[[str, _Scan], Row]] = {
    "TOPIC": _topic,
    "CONCEPT": _concept,
    "POINT": lambda body, state: parse_point(body, state.concept),
    "CONTEXT": lambda body, state: parse_context(body, state.concept, state.topic),
    "MENTIONED": lambda body, _state: parse_mentioned(body),
    "EDGE": lambda body, _state: parse_edge(body),
}


def parse_scan(text: str) -> ScanParse:
    """Parse the model's line-format output. Unknown or prose lines are skipped, not counted."""
    state = _Scan()
    for tag, body in tagged_lines(text):
        handler = HANDLERS.get(tag)
        if handler is None:
            continue
        try:
            row = handler(body, state)
        except BadLine:
            state.bad_lines += 1
            continue
        state.rows.append(row)
    return {"rows": state.rows, "bad_lines": state.bad_lines}
