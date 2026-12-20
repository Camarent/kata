"""Match prompt: ask the model how two scanned concepts relate, one candidate pair per prompt.

Pure: builds strings only, no I/O. The reply format is the one kata_worker.match_lines parses:
`ANSWER: <label> [<direction>] | confidence: high|low | reason: <text>`.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

PROMPT_VERSION = "match-1"

MATCH_SYSTEM_PROMPT = """You judge how two concepts from one study source relate.

Answer with exactly one line and nothing else:
ANSWER: <label> [<direction>] | confidence: <high or low> | reason: <one short sentence>

<label> is one of: same, example_of, part_of, requires, related, new.
Add <direction> only for example_of, part_of and requires: a_to_b when concept A is the example, part or requirement of concept B; b_to_a when concept B is the example, part or requirement of concept A.
Use same when both names mean one concept. Use new when they are different concepts with no useful link.
Use confidence: low when the descriptions do not settle the answer.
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


def build_match_prompts(candidates: Sequence[tuple[MatchSide, MatchSide]]) -> list[str]:
    """Build one user message per candidate pair, in the order given. An empty list gives no prompts."""
    return [build_match_prompt(first, second) for first, second in candidates]
