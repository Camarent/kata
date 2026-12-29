"""Match judge: prompts with both descriptions and quotes, reply line parser keyed by candidate number, bad lines counted."""

from __future__ import annotations

import pytest
from kata_worker.match_lines import MatchAnswer, parse_match
from kata_worker.match_prompt import (
    MATCH_SYSTEM_PROMPT,
    PROMPT_VERSION,
    MatchSide,
    build_candidates_prompt,
    build_match_prompt,
)

ALPHA = MatchSide(
    name="Mitochondrion",
    description="Organelle that makes ATP",
    quote="The mitochondrion makes ATP.",
)
BETA = MatchSide(name="Cell energy", description="How cells get power", quote="Cells need energy.")
GAMMA = MatchSide(
    name="Respiration", description="Breaking sugar for energy", quote="Cells respire."
)


def test_prompt_carries_both_descriptions_and_quotes() -> None:
    prompt = build_match_prompt(ALPHA, BETA)
    for text in (
        ALPHA.name,
        ALPHA.description,
        ALPHA.quote,
        BETA.name,
        BETA.description,
        BETA.quote,
    ):
        assert text in prompt


def test_prompt_version_is_pinned() -> None:
    assert PROMPT_VERSION == "match-3"


def test_system_prompt_has_no_bracket_placeholder() -> None:
    assert "[" not in MATCH_SYSTEM_PROMPT


def test_system_prompt_keeps_the_opening_words() -> None:
    assert MATCH_SYSTEM_PROMPT.startswith("You judge how two concepts")


def test_system_prompt_gives_one_numbered_example_line() -> None:
    assert (
        "ANSWER: 2 | part_of b_to_a | confidence: high | reason: candidate 2 contains concept A."
        in MATCH_SYSTEM_PROMPT
    )


def test_system_prompt_asks_for_the_numbered_line_form() -> None:
    assert (
        "ANSWER: <number> | <label> | confidence: <high or low> | reason: <one short sentence>"
        in MATCH_SYSTEM_PROMPT
    )


def test_prompt_puts_first_concept_as_a() -> None:
    prompt = build_match_prompt(ALPHA, BETA)
    assert prompt.index("Concept A: Mitochondrion") < prompt.index("Concept B: Cell energy")


def test_candidates_prompt_gives_concept_a_once_then_each_candidate_numbered_from_one() -> None:
    prompt = build_candidates_prompt(ALPHA, [BETA, GAMMA])
    assert prompt.count("Concept A: Mitochondrion") == 1
    assert prompt.index("Concept A: Mitochondrion") < prompt.index("Candidate 1: Cell energy")
    assert prompt.index("Candidate 1: Cell energy") < prompt.index("Candidate 2: Respiration")
    for text in (BETA.description, BETA.quote, GAMMA.description, GAMMA.quote):
        assert text in prompt


def test_undirected_label_parses_without_direction() -> None:
    reply = "ANSWER: 1 | same | confidence: high | reason: both name one organelle"
    assert parse_match(reply, 1) == {
        "answers": {1: MatchAnswer("same", None, "high", "both name one organelle")},
        "bad_lines": 0,
    }


@pytest.mark.parametrize("direction", ["a_to_b", "b_to_a"])
def test_directed_label_keeps_its_direction(direction: str) -> None:
    reply = f"ANSWER: 1 | part_of {direction} | confidence: low | reason: one is inside the other"
    assert parse_match(reply, 1)["answers"] == {
        1: MatchAnswer("part_of", direction, "low", "one is inside the other")
    }


@pytest.mark.parametrize("direction", ["[a_to_b]", "[b_to_a]"])
def test_directed_label_accepts_bracketed_direction(direction: str) -> None:
    reply = f"ANSWER: 1 | requires {direction} | confidence: high | reason: needed first"
    assert parse_match(reply, 1)["answers"] == {
        1: MatchAnswer("requires", direction.strip("[]"), "high", "needed first")
    }


@pytest.mark.parametrize("direction", ["[b_to_a", "b_to_a]", "[b_to_a)", "(b_to_a]"])
def test_half_bracketed_direction_is_bad(direction: str) -> None:
    reply = f"ANSWER: 1 | part_of {direction} | confidence: high | reason: x"
    assert parse_match(reply, 1) == {"answers": {}, "bad_lines": 1}


def test_directed_label_without_direction_is_bad() -> None:
    reply = "ANSWER: 1 | requires | confidence: high | reason: needed first"
    assert parse_match(reply, 1) == {"answers": {}, "bad_lines": 1}


def test_undirected_label_with_direction_is_bad() -> None:
    reply = "ANSWER: 1 | related a_to_b | confidence: high | reason: same field"
    assert parse_match(reply, 1)["bad_lines"] == 1


def test_unknown_label_and_confidence_are_bad() -> None:
    reply = "\n".join(
        [
            "ANSWER: 1 | sibling | confidence: high | reason: x",
            "ANSWER: 2 | new | confidence: maybe | reason: x",
        ]
    )
    assert parse_match(reply, 2) == {"answers": {}, "bad_lines": 2}


def test_empty_reason_is_bad() -> None:
    assert parse_match("ANSWER: 1 | new | confidence: high | reason:", 1) == {
        "answers": {},
        "bad_lines": 1,
    }


def test_numbered_answers_map_to_candidates() -> None:
    reply = "\n".join(
        [
            "ANSWER: 2 | new | confidence: low | reason: unrelated",
            "ANSWER: 1 | same | confidence: high | reason: one concept",
            "ANSWER: 3 | related | confidence: high | reason: same field",
        ]
    )
    assert parse_match(reply, 3) == {
        "answers": {
            1: MatchAnswer("same", None, "high", "one concept"),
            2: MatchAnswer("new", None, "low", "unrelated"),
            3: MatchAnswer("related", None, "high", "same field"),
        },
        "bad_lines": 0,
    }


def test_out_of_range_and_repeated_numbers_are_bad_lines() -> None:
    reply = "\n".join(
        [
            "ANSWER: 0 | new | confidence: low | reason: no such candidate",
            "ANSWER: 4 | new | confidence: low | reason: past the last candidate",
            "ANSWER: 2 | same | confidence: high | reason: first answer for two",
            "ANSWER: 2 | new | confidence: low | reason: second answer for two",
        ]
    )
    parsed = parse_match(reply, 3)
    assert parsed == {
        "answers": {2: MatchAnswer("same", None, "high", "first answer for two")},
        "bad_lines": 3,
    }


def test_unnumbered_line_is_read_only_for_one_candidate() -> None:
    reply = "ANSWER: same | confidence: high | reason: one concept"
    assert parse_match(reply, 1) == {
        "answers": {1: MatchAnswer("same", None, "high", "one concept")},
        "bad_lines": 0,
    }
    assert parse_match(reply, 2) == {"answers": {}, "bad_lines": 1}


def test_bad_line_drops_only_that_line() -> None:
    reply = "\n".join(
        [
            "ANSWER: 1 | same | confidence: high | reason: first",
            "ANSWER: broken line",
            "ANSWER: 3 | new | confidence: low | reason: third",
        ]
    )
    parsed = parse_match(reply, 3)
    assert [answer.reason for answer in parsed["answers"].values()] == ["first", "third"]
    assert parsed["bad_lines"] == 1


def test_prose_and_fences_are_skipped_not_counted() -> None:
    reply = "Sure, here it is.\n```\nANSWER: 1 | new | confidence: high | reason: no link\n```"
    assert parse_match(reply, 1) == {
        "answers": {1: MatchAnswer("new", None, "high", "no link")},
        "bad_lines": 0,
    }
