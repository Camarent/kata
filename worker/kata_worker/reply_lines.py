"""Helpers for line-format model replies: tagged lines, fields and label stripping.

Pure: no I/O and no kata_core import. A parser raises BadLine for a malformed line; its caller counts
the line and drops it. Blank lines, code fences and lines without a colon are never tagged lines.
"""

from __future__ import annotations

import re
from collections.abc import Iterator

from kata_worker.json_repair import FENCE

PIPE = "|"
# A pipe with whitespace on both sides. Lookarounds, not `\s+`, so the next pipe keeps its left space.
DEFAULT_SEPARATOR_PATTERN = re.compile(r"(?<=\s)\|(?=\s)")
# A pipe with no other pipe right before or after it. The pipe separator, and the fallback of a
# body with no spaced pipe, split on these, so `a || b` stays one field.
BARE_PIPE_PATTERN = re.compile(r"(?<!\|)\|(?!\|)")


class BadLine(Exception):
    """A line of a model reply is malformed. The caller counts it and drops the line."""


def tagged_lines(text: str) -> Iterator[tuple[str, str]]:
    """Yield (tag, body) for each `TAG: body` line; the tag and body are stripped."""
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith(FENCE):
            continue
        tag, sep, body = line.partition(":")
        if not sep:
            continue
        yield tag.strip(), body.strip()


def split_fields(body: str, separator: str | None = None) -> list[str]:
    """Split a body into stripped fields.

    With no separator, a body that has a pipe with whitespace on both sides splits on those pipes
    only, so `a || b` stays one field and an unspaced pipe stays in its field; a body with no such
    pipe splits on each bare pipe, so `a|b|c` gives three fields. With the pipe separator, the body
    splits on each bare pipe, so `| | name` keeps its empty leading fields. Any other separator
    splits on that text. Empty fields are kept.
    """
    if separator is None:
        pieces = _split_pipe_body(body)
    elif separator == PIPE:
        pieces = BARE_PIPE_PATTERN.split(body)
    else:
        pieces = body.split(separator)
    return [piece.strip() for piece in pieces]


def _split_pipe_body(body: str) -> list[str]:
    if DEFAULT_SEPARATOR_PATTERN.search(body):
        return DEFAULT_SEPARATOR_PATTERN.split(body)
    return BARE_PIPE_PATTERN.split(body)


def require_fields(body: str, count: int, separator: str | None = None) -> list[str]:
    """Split a body and return its fields; raise BadLine unless there are exactly count non-empty fields."""
    parts = split_fields(body, separator)
    if len(parts) != count or "" in parts:
        raise BadLine
    return parts


def single_value(body: str) -> str:
    """Return the stripped body as one value, pipes kept; raise BadLine when it is empty."""
    value = body.strip()
    if not value:
        raise BadLine
    return value


def optional_text(value: str) -> str | None:
    """Return the stripped value, or None when it is empty or the word `null` in any case."""
    text = value.strip()
    if text == "" or text.lower() == "null":
        return None
    return text


def strip_label(value: str, label: str) -> str:
    """Drop one leading `label:` (the label matched in any case) and return the stripped rest."""
    head, sep, rest = value.partition(":")
    if sep and head.strip().lower() == label.lower():
        return rest.strip()
    return value.strip()
