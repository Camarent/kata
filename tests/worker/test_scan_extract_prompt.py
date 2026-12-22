"""The scan_extract prompt asks for a one-sentence definition of at most 25 words and keeps its other rules."""

from __future__ import annotations

import pytest
from kata_worker.handlers import scan_extract

PROMPT = scan_extract.SCAN_SYSTEM_PROMPT


def test_prompt_asks_for_a_one_sentence_definition_of_at_most_25_words() -> None:
    assert "<one sentence of at most 25 words>" in PROMPT


def test_prompt_no_longer_asks_for_a_one_line_definition() -> None:
    assert "<one line>" not in PROMPT


@pytest.mark.parametrize(
    "rule",
    [
        pytest.param("The word is the text as written in the block.", id="word"),
        pytest.param("Use the name from known when the concept is there.", id="canonical_name"),
        pytest.param("name it with the canonical concept name, not with the word.", id="alias"),
        pytest.param("A concept name is a short noun phrase of at most 4 words", id="name_4_words"),
        pytest.param("| same_as: <known name> | confidence: <0 to 1>", id="same_as"),
        pytest.param("omit them when unsure.", id="same_as_unsure"),
        pytest.param(
            "Fill candidates only when the word could mean several concepts", id="candidates"
        ),
        pytest.param("Write only those lines: no prose, no code fence.", id="no_fence"),
    ],
)
def test_prompt_keeps_the_existing_rule(rule: str) -> None:
    assert rule in PROMPT
