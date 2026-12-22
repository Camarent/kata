"""Multi-line fields of line-format model replies, and the NONE reply.

Pure: no I/O and no kata_core import. A field starts at a `TAG: body` line whose tag is wanted. Untagged
lines, and tagged lines of other tags, continue the open field with their indentation kept. A blank line
closes the open field, except a Q field, which keeps blank lines inside it.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator

from kata_worker.json_repair import FENCE
from kata_worker.reply_lines import tagged_lines

NONE_LINE = "NONE"
QUESTION_TAG = "Q"
# A field of one line: its following lines are never appended to it.
SINGLE_LINE_TAGS = frozenset({"TITLE"})


def is_none_line(line: str) -> bool:
    """True when the stripped line is NONE, or starts with NONE: (the NONE reply)."""
    stripped = line.strip()
    return stripped == NONE_LINE or stripped.startswith(NONE_LINE + ":")


def _joined(parts: list[str]) -> str:
    """The field body: the lines joined by newlines, without leading or trailing blank lines."""
    return "\n".join(parts).rstrip().lstrip("\n")


def joined_lines(text: str, tags: Iterable[str]) -> Iterator[tuple[str, str]]:
    """Yield (tag, body) for each field of a wanted tag; the body keeps the lines that continue it."""
    wanted = frozenset(tags)
    tag: str | None = None
    parts: list[str] = []
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith(FENCE):
            continue
        if not line:
            if tag == QUESTION_TAG:
                parts.append("")
            elif tag is not None:
                yield tag, _joined(parts)
                tag, parts = None, []
            continue
        tagged = next(tagged_lines(line), None)
        if tagged is not None and tagged[0] in wanted:
            name, body = tagged
            if tag is not None:
                yield tag, _joined(parts)
            if name in SINGLE_LINE_TAGS:
                yield name, body
                tag, parts = None, []
            else:
                tag, parts = name, [body]
        elif tag is not None:
            parts.append(raw.rstrip())
    if tag is not None:
        yield tag, _joined(parts)
