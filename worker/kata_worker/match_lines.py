"""Parse the match judge's reply (see match_prompt): one `ANSWER:` line per pair, turned into answers.

Pure: no I/O and no kata_core import. A malformed line is dropped and counted in bad_lines;
syntax never fails a job. Prose lines and code fences are skipped without being counted.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TypedDict

from kata_worker.json_repair import FENCE

TAG = "ANSWER"
LABELS = ("same", "example_of", "part_of", "requires", "related", "new")
DIRECTED = ("example_of", "part_of", "requires")
DIRECTIONS = ("a_to_b", "b_to_a")
CONFIDENCES = ("high", "low")
CONFIDENCE_KEY = "confidence"
REASON_KEY = "reason"


@dataclass(frozen=True, slots=True)
class MatchAnswer:
    """One judged pair: the label, its direction (None unless the label is directed), confidence and reason."""

    label: str
    direction: str | None
    confidence: str
    reason: str


class MatchParse(TypedDict):
    """The parsed reply: answers in file order, and how many lines were dropped."""

    answers: list[MatchAnswer]
    bad_lines: int


class _BadLine(Exception):
    """Internal: the current line is malformed. The caller counts it and drops the line."""


@dataclass
class _Match:
    """Parser state for one reply: the answers so far and the dropped-line count."""

    answers: list[MatchAnswer] = field(default_factory=list)
    bad_lines: int = 0


def _fields(body: str) -> list[str]:
    """Split a body on `|`, strip each field, and reject any empty field."""
    parts = [part.strip() for part in body.split("|")]
    if "" in parts:
        raise _BadLine
    return parts


def _keyed(part: str, key_name: str) -> str:
    """Split a `key: value` field. The key must be key_name and the value non-empty."""
    key, sep, value = part.partition(":")
    value = value.strip()
    if not sep or key.strip() != key_name or value == "":
        raise _BadLine
    return value


def _label_and_direction(part: str) -> tuple[str, str | None]:
    """Read `<label>` or `<label> <direction>`. A directed label needs a direction; others take none."""
    words = part.split()
    if len(words) not in (1, 2):
        raise _BadLine
    label = words[0]
    direction = words[1] if len(words) == 2 else None
    if label not in LABELS:
        raise _BadLine
    if label in DIRECTED:
        if direction not in DIRECTIONS:
            raise _BadLine
    elif direction is not None:
        raise _BadLine
    return label, direction


def _answer(body: str) -> MatchAnswer:
    parts = _fields(body)
    if len(parts) != 3:
        raise _BadLine
    label, direction = _label_and_direction(parts[0])
    confidence = _keyed(parts[1], CONFIDENCE_KEY)
    if confidence not in CONFIDENCES:
        raise _BadLine
    reason = _keyed(parts[2], REASON_KEY)
    return MatchAnswer(label=label, direction=direction, confidence=confidence, reason=reason)


def parse_match(text: str) -> MatchParse:
    """Parse the judge's reply. Lines not starting with `ANSWER:` are skipped, not counted."""
    state = _Match()
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith(FENCE):
            continue
        tag, sep, body = line.partition(":")
        if tag.strip() != TAG or not sep:
            continue
        try:
            answer = _answer(body)
        except _BadLine:
            state.bad_lines += 1
            continue
        state.answers.append(answer)
    return {"answers": state.answers, "bad_lines": state.bad_lines}
