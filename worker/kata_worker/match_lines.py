"""Parse the match judge's reply (see match_prompt): one `ANSWER:` line per pair, turned into answers.

Pure: no I/O and no kata_core import. A malformed line is dropped and counted in bad_lines;
syntax never fails a job. Prose lines and code fences are skipped without being counted.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TypedDict

from kata_worker.reply_lines import PIPE, BadLine, require_fields, tagged_lines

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


@dataclass
class _Match:
    """Parser state for one reply: the answers so far and the dropped-line count."""

    answers: list[MatchAnswer] = field(default_factory=list)
    bad_lines: int = 0


def _keyed(part: str, key_name: str) -> str:
    """Split a `key: value` field. The key must be key_name and the value non-empty."""
    key, sep, value = part.partition(":")
    value = value.strip()
    if not sep or key.strip() != key_name or value == "":
        raise BadLine
    return value


def _direction_word(word: str) -> str:
    """Read a direction written bare (`b_to_a`) or in both brackets (`[b_to_a]`). One bracket alone is bad."""
    opens, closes = word.startswith("["), word.endswith("]")
    if opens != closes:
        raise BadLine
    if opens:
        return word[1:-1]
    return word


def _label_and_direction(part: str) -> tuple[str, str | None]:
    """Read `<label>` or `<label> <direction>`. A directed label needs a direction; others take none."""
    words = part.split()
    if len(words) not in (1, 2):
        raise BadLine
    label = words[0]
    direction = _direction_word(words[1]) if len(words) == 2 else None
    if label not in LABELS:
        raise BadLine
    if label in DIRECTED:
        if direction not in DIRECTIONS:
            raise BadLine
    elif direction is not None:
        raise BadLine
    return label, direction


def _answer(body: str) -> MatchAnswer:
    parts = require_fields(body, 3, PIPE)
    label, direction = _label_and_direction(parts[0])
    confidence = _keyed(parts[1], CONFIDENCE_KEY)
    if confidence not in CONFIDENCES:
        raise BadLine
    reason = _keyed(parts[2], REASON_KEY)
    return MatchAnswer(label=label, direction=direction, confidence=confidence, reason=reason)


def parse_match(text: str) -> MatchParse:
    """Parse the judge's reply. Lines not starting with `ANSWER:` are skipped, not counted."""
    state = _Match()
    for tag, body in tagged_lines(text):
        if tag != TAG:
            continue
        try:
            answer = _answer(body)
        except BadLine:
            state.bad_lines += 1
            continue
        state.answers.append(answer)
    return {"answers": state.answers, "bad_lines": state.bad_lines}
