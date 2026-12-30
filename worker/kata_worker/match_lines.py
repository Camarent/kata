"""Parse the match judge's reply (see match_prompt): one `ANSWER:` line per candidate, keyed by its number.

Pure: no I/O and no kata_core import. A malformed line is dropped and counted in bad_lines;
syntax never fails a job. Prose lines and code fences are skipped without being counted.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TypedDict

from kata_worker.reply_lines import PIPE, BadLine, require_fields, split_fields, tagged_lines

TAG = "ANSWER"
LABELS = ("same", "example_of", "part_of", "requires", "related", "new")
DIRECTED = ("example_of", "part_of", "requires")
DIRECTIONS = ("a_to_b", "b_to_a")
CONFIDENCES = ("high", "low")
CONFIDENCE_KEY = "confidence"
REASON_KEY = "reason"
# A numbered line: number, label, confidence, reason. An unnumbered line has no number field.
NUMBERED_FIELDS = 4
UNNUMBERED_FIELDS = 3
SINGLE_CANDIDATE = 1


@dataclass(frozen=True, slots=True)
class MatchAnswer:
    """One judged candidate: the label, its direction (None unless the label is directed), confidence and reason."""

    label: str
    direction: str | None
    confidence: str
    reason: str


class MatchParse(TypedDict):
    """The parsed reply: answers by candidate number, and how many lines were dropped."""

    answers: dict[int, MatchAnswer]
    bad_lines: int


@dataclass
class _Match:
    """Parser state for one reply: the answers so far and the dropped-line count."""

    answers: dict[int, MatchAnswer] = field(default_factory=dict)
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


def _candidate_number(part: str, count: int) -> int:
    """Read the number field: digits, from 1 to count. Anything else is bad."""
    if not part.isdecimal():
        raise BadLine
    number = int(part)
    if not 1 <= number <= count:
        raise BadLine
    return number


def _answer(label_part: str, confidence_part: str, reason_part: str) -> MatchAnswer:
    label, direction = _label_and_direction(label_part)
    confidence = _keyed(confidence_part, CONFIDENCE_KEY)
    if confidence not in CONFIDENCES:
        raise BadLine
    reason = _keyed(reason_part, REASON_KEY)
    return MatchAnswer(label=label, direction=direction, confidence=confidence, reason=reason)


def _numbered_answer(body: str, count: int) -> tuple[int, MatchAnswer]:
    """Read `<number> | <label> | confidence: ... | reason: ...`; the number must be one of 1 to count."""
    number_part, *rest = require_fields(body, NUMBERED_FIELDS, PIPE)
    number = _candidate_number(number_part, count)
    return number, _answer(*rest)


def _line_answer(body: str, count: int) -> tuple[int, MatchAnswer]:
    """Read one answer line. Without a number the line is candidate 1, and only when count is 1."""
    if len(split_fields(body, PIPE)) == NUMBERED_FIELDS:
        return _numbered_answer(body, count)
    if count != SINGLE_CANDIDATE:
        raise BadLine
    return SINGLE_CANDIDATE, _answer(*require_fields(body, UNNUMBERED_FIELDS, PIPE))


def parse_match(text: str, count: int = SINGLE_CANDIDATE) -> MatchParse:
    """Parse the judge's reply for `count` candidates. Lines not starting with `ANSWER:` are skipped, not counted.

    A line whose number is outside 1 to count, a second line for a number already answered, and an
    unnumbered line when count is more than 1 are bad lines; the first line for a number is kept.
    """
    state = _Match()
    for tag, body in tagged_lines(text):
        if tag != TAG:
            continue
        try:
            number, answer = _line_answer(body, count)
        except BadLine:
            state.bad_lines += 1
            continue
        if number in state.answers:
            state.bad_lines += 1
            continue
        state.answers[number] = answer
    return {"answers": state.answers, "bad_lines": state.bad_lines}
