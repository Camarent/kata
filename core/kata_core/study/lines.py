"""Parse a model reply made of pipe-separated lines: `KIND|field|field|...`.

Kinds are upper case and each kind has a fixed field count. The last field takes any further
pipes, so free text may contain `|`.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

PIPE = "|"
FENCE = "```"


@dataclass(frozen=True, slots=True)
class ParsedLine:
    """One accepted reply line: its upper-case kind and its stripped fields."""

    kind: str
    fields: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class ParsedReply:
    """The accepted lines in reply order, and how many non-blank lines were dropped."""

    lines: tuple[ParsedLine, ...]
    dropped: int


def _parse_line(line: str, field_counts: Mapping[str, int]) -> ParsedLine | None:
    """Return the parsed line, or None when its kind is unknown or it has too few fields."""
    if PIPE not in line:
        return None
    kind, _, rest = line.partition(PIPE)
    kind = kind.strip()
    if kind not in field_counts:
        return None
    count = field_counts[kind]
    fields = tuple(field.strip() for field in rest.split(PIPE, count - 1))
    if len(fields) < count:
        return None
    return ParsedLine(kind=kind, fields=fields)


def parse_reply(reply: str, field_counts: Mapping[str, int]) -> ParsedReply:
    """Parse `reply` into lines whose kind is a key of `field_counts`.

    Blank lines and code-fence lines (starting with three backticks) are skipped and not
    counted. Any other line that does not parse (no pipe, unknown or lowercase kind, too few
    fields) is dropped and counted in `dropped`. The last field keeps any further pipes.
    """
    lines: list[ParsedLine] = []
    dropped = 0
    for raw in reply.splitlines():
        line = raw.strip()
        if not line or line.startswith(FENCE):
            continue
        parsed = _parse_line(line, field_counts)
        if parsed is None:
            dropped += 1
        else:
            lines.append(parsed)
    return ParsedReply(lines=tuple(lines), dropped=dropped)
