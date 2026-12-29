"""Match prompt: ask the model how one scanned concept relates to each of its candidates, in one call.

Pure: builds strings only, no I/O. The reply format is the one kata_worker.match_lines parses:
`ANSWER: <number> | <label> | confidence: high|low | reason: <text>`, one line per candidate, with a
direction (a_to_b or b_to_a) after the label only for the directed labels example_of, part_of and requires.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

PROMPT_VERSION = "match-3"

MATCH_SYSTEM_PROMPT = """You judge how two concepts from one study source relate.

The user message gives concept A once, then the candidates, numbered from 1. Judge concept A
against each candidate. Answer with one line per candidate, with no prose before or after them.
Each line has this form:
ANSWER: <number> | <label> | confidence: <high or low> | reason: <one short sentence>

<number> is the number of the candidate the line judges.
<label> is one of: same, example_of, part_of, requires, related, new.
For example_of, part_of and requires, put a direction after the label: a_to_b when concept A is the example, part or requirement of the candidate; b_to_a when the candidate is the example, part or requirement of concept A.
Use same when both names mean one concept. Use new when they are different concepts with no useful link.
Use confidence: low when the descriptions do not settle the answer.

Example line for candidate 2:
ANSWER: 2 | part_of b_to_a | confidence: high | reason: candidate 2 contains concept A.
"""


@dataclass(frozen=True, slots=True)
class MatchSide:
    """One scanned concept as the judge sees it: its name, its description and the source quote."""

    name: str
    description: str
    quote: str


def build_match_prompt(first: MatchSide, second: MatchSide) -> str:
    """Build the user message for one pair: both descriptions and both quotes, A first, B second."""
    return "\n".join(
        [
            f"Concept A: {first.name}",
            f"Description A: {first.description}",
            f"Quote A: {first.quote}",
            "",
            f"Concept B: {second.name}",
            f"Description B: {second.description}",
            f"Quote B: {second.quote}",
        ]
    )


def build_candidates_prompt(first: MatchSide, candidates: Sequence[MatchSide]) -> str:
    """Build the user message for one concept and its candidates: concept A once, then each candidate
    under its number from 1, in the order given."""
    lines = [
        f"Concept A: {first.name}",
        f"Description A: {first.description}",
        f"Quote A: {first.quote}",
    ]
    for number, side in enumerate(candidates, start=1):
        lines += [
            "",
            f"Candidate {number}: {side.name}",
            f"Description {number}: {side.description}",
            f"Quote {number}: {side.quote}",
        ]
    return "\n".join(lines)
