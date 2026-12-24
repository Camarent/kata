"""Match judge: prompt per pair with both descriptions and quotes, reply line parser, bad lines counted."""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from kata_worker.match_lines import MatchAnswer, parse_match
from kata_worker.match_prompt import (
    MATCH_SYSTEM_PROMPT,
    PROMPT_VERSION,
    MatchSide,
    build_match_prompt,
    build_match_prompts,
)

ALPHA = MatchSide(
    name="Mitochondrion",
    description="Organelle that makes ATP",
    quote="The mitochondrion makes ATP.",
)
BETA = MatchSide(name="Cell energy", description="How cells get power", quote="Cells need energy.")


class FakeJudge:
    """Canned replies keyed by the (A name, B name) pair. An unknown pair fails the test loudly."""

    def __init__(self, replies: Mapping[tuple[str, str], str]) -> None:
        self._replies = dict(replies)

    def __call__(self, first: MatchSide, second: MatchSide) -> str:
        return self._replies[(first.name, second.name)]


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
    assert PROMPT_VERSION == "match-2"


def test_system_prompt_has_no_bracket_placeholder() -> None:
    assert "[" not in MATCH_SYSTEM_PROMPT


def test_system_prompt_gives_one_example_line() -> None:
    assert (
        "ANSWER: part_of b_to_a | confidence: high | reason: B contains A." in MATCH_SYSTEM_PROMPT
    )


def test_prompt_puts_first_concept_as_a() -> None:
    prompt = build_match_prompt(ALPHA, BETA)
    assert prompt.index("Concept A: Mitochondrion") < prompt.index("Concept B: Cell energy")


def test_candidate_list_gives_one_prompt_per_pair_in_order() -> None:
    prompts = build_match_prompts([(ALPHA, BETA), (BETA, ALPHA)])
    assert prompts == [build_match_prompt(ALPHA, BETA), build_match_prompt(BETA, ALPHA)]


def test_empty_candidate_list_gives_no_prompts() -> None:
    assert build_match_prompts([]) == []


def test_undirected_label_parses_without_direction() -> None:
    reply = "ANSWER: same | confidence: high | reason: both name one organelle"
    assert parse_match(reply) == {
        "answers": [MatchAnswer("same", None, "high", "both name one organelle")],
        "bad_lines": 0,
    }


@pytest.mark.parametrize("direction", ["a_to_b", "b_to_a"])
def test_directed_label_keeps_its_direction(direction: str) -> None:
    reply = f"ANSWER: part_of {direction} | confidence: low | reason: one is inside the other"
    assert parse_match(reply)["answers"] == [
        MatchAnswer("part_of", direction, "low", "one is inside the other")
    ]


@pytest.mark.parametrize("direction", ["[a_to_b]", "[b_to_a]"])
def test_directed_label_accepts_bracketed_direction(direction: str) -> None:
    reply = f"ANSWER: requires {direction} | confidence: high | reason: needed first"
    assert parse_match(reply)["answers"] == [
        MatchAnswer("requires", direction.strip("[]"), "high", "needed first")
    ]


@pytest.mark.parametrize("direction", ["[b_to_a", "b_to_a]", "[b_to_a)", "(b_to_a]"])
def test_half_bracketed_direction_is_bad(direction: str) -> None:
    reply = f"ANSWER: part_of {direction} | confidence: high | reason: x"
    assert parse_match(reply) == {"answers": [], "bad_lines": 1}


def test_directed_label_without_direction_is_bad() -> None:
    assert parse_match("ANSWER: requires | confidence: high | reason: needed first") == {
        "answers": [],
        "bad_lines": 1,
    }


def test_undirected_label_with_direction_is_bad() -> None:
    assert (
        parse_match("ANSWER: related a_to_b | confidence: high | reason: same field")["bad_lines"]
        == 1
    )


def test_unknown_label_and_confidence_are_bad() -> None:
    reply = "\n".join(
        [
            "ANSWER: sibling | confidence: high | reason: x",
            "ANSWER: new | confidence: maybe | reason: x",
        ]
    )
    assert parse_match(reply) == {"answers": [], "bad_lines": 2}


def test_empty_reason_is_bad() -> None:
    assert parse_match("ANSWER: new | confidence: high | reason:") == {
        "answers": [],
        "bad_lines": 1,
    }


def test_bad_line_drops_only_that_line() -> None:
    reply = "\n".join(
        [
            "ANSWER: same | confidence: high | reason: first",
            "ANSWER: broken line",
            "ANSWER: new | confidence: low | reason: third",
        ]
    )
    parsed = parse_match(reply)
    assert [answer.reason for answer in parsed["answers"]] == ["first", "third"]
    assert parsed["bad_lines"] == 1


def test_prose_and_fences_are_skipped_not_counted() -> None:
    reply = "Sure, here it is.\n```\nANSWER: new | confidence: high | reason: no link\n```"
    assert parse_match(reply) == {
        "answers": [MatchAnswer("new", None, "high", "no link")],
        "bad_lines": 0,
    }


def test_fake_judge_answers_by_pair() -> None:
    judge = FakeJudge(
        {("Mitochondrion", "Cell energy"): "ANSWER: related | confidence: high | reason: close"}
    )
    reply = judge(ALPHA, BETA)
    assert parse_match(reply)["answers"] == [MatchAnswer("related", None, "high", "close")]


def test_fake_judge_bad_reply_is_counted_not_fatal() -> None:
    judge = FakeJudge(
        {("Mitochondrion", "Cell energy"): "ANSWER: part_of | confidence: high | reason: x"}
    )
    parsed = parse_match(judge(ALPHA, BETA))
    assert parsed == {"answers": [], "bad_lines": 1}
