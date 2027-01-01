"""check_lesson: quotes prove against their sources, items pass the dojo rules, order is text-only."""

from __future__ import annotations

import itertools
from typing import Any

import pytest

from kata_core.trainer.lesson_content import LessonError, check_lesson

BODY_1 = "The mitochondria is the powerhouse of the cell. It makes ATP for the cell."
GOOD_TEXT = "The mitochondria is the powerhouse"
SOURCES = {
    "s1": ("Chapter 1", BODY_1),
    "s2": ("Chapter 2", "Enzymes lower activation energy."),
}
CONCEPTS = frozenset({"c1"})


def _lesson(**changes: Any) -> dict[str, Any]:
    lesson: dict[str, Any] = {
        "explanation": "Cells make energy in organelles.",
        "example": "A muscle cell uses many of them.",
        "quotes": [{"source_id": "s1", "text": GOOD_TEXT}],
        "practice": [
            {
                "type": "choice",
                "prompt": "What makes ATP?",
                "choices": ["Mitochondria", "Nucleus", "Ribosome"],
                "answer_index": 0,
            },
            {
                "type": "gap",
                "prompt": "The cell's powerhouse is the __.",
                "answers": ["mitochondria"],
            },
            {"type": "card", "prompt": "Define ATP", "back": "Energy currency"},
        ],
        "check": [
            {
                "concept_id": "c1",
                "question": "Which organelle makes ATP?",
                "choices": ["Mitochondria", "Nucleus"],
                "answer_index": 0,
            }
        ],
    }
    lesson.update(changes)
    return lesson


def _check(lesson: dict[str, Any]) -> dict[str, Any]:
    return check_lesson(lesson, CONCEPTS, SOURCES)


def _prompts(result: dict[str, Any]) -> list[str]:
    return [item["prompt"] for item in result["practice"]]


BASE_PROMPTS = ["What makes ATP?", "The cell's powerhouse is the __.", "Define ATP"]


def test_valid_lesson_is_kept_with_listed_keys_only() -> None:
    result = _check(_lesson(extra="dropped"))
    assert set(result) == {"explanation", "quotes", "example", "practice", "check"}
    assert _prompts(result) == BASE_PROMPTS


def test_invented_quote_is_dropped() -> None:
    quotes = [
        {"source_id": "s1", "text": GOOD_TEXT},
        {"source_id": "s1", "text": "Cells divide by mitosis daily"},
    ]
    result = _check(_lesson(quotes=quotes))
    assert [quote["text"] for quote in result["quotes"]] == [GOOD_TEXT]


def test_quote_of_another_source_is_dropped() -> None:
    quotes = [{"source_id": "s2", "text": GOOD_TEXT}, {"source_id": "s1", "text": GOOD_TEXT}]
    result = _check(_lesson(quotes=quotes))
    assert [quote["source_id"] for quote in result["quotes"]] == ["s1"]


def test_source_id_not_in_sources_is_dropped() -> None:
    quotes = [{"source_id": "s9", "text": GOOD_TEXT}, {"source_id": "s1", "text": GOOD_TEXT}]
    result = _check(_lesson(quotes=quotes))
    assert [quote["source_id"] for quote in result["quotes"]] == ["s1"]


def test_short_quote_is_dropped() -> None:
    quotes = [{"source_id": "s1", "text": "powerhouse"}, {"source_id": "s1", "text": GOOD_TEXT}]
    result = _check(_lesson(quotes=quotes))
    assert [quote["text"] for quote in result["quotes"]] == [GOOD_TEXT]


def test_kept_quote_carries_source_label() -> None:
    result = _check(_lesson())
    assert result["quotes"] == [{"source_id": "s1", "label": "Chapter 1", "text": GOOD_TEXT}]


def test_quote_over_text_limit_is_dropped() -> None:
    long_body = "The mitochondria is the powerhouse " + "a" * 2000
    sources = {**SOURCES, "s3": ("Chapter 3", long_body)}
    quotes = [{"source_id": "s3", "text": long_body}, {"source_id": "s1", "text": GOOD_TEXT}]
    result = check_lesson(_lesson(quotes=quotes), CONCEPTS, sources)
    assert [quote["text"] for quote in result["quotes"]] == [GOOD_TEXT]


def test_lesson_without_kept_quote_raises() -> None:
    quotes = [{"source_id": "s1", "text": "Cells divide by mitosis daily"}]
    with pytest.raises(LessonError, match="quote"):
        _check(_lesson(quotes=quotes))


@pytest.mark.parametrize(
    ("field", "value"),
    [
        pytest.param("explanation", "", id="explanation_empty"),
        pytest.param("explanation", "   ", id="explanation_blank"),
        pytest.param("explanation", "x" * 4001, id="explanation_too_long"),
        pytest.param("explanation", "Cells\x07 make energy", id="explanation_control_char"),
        pytest.param("example", "", id="example_empty"),
        pytest.param("example", "x" * 4001, id="example_too_long"),
    ],
)
def test_bad_explanation_or_example_raises_naming_field(field: str, value: str) -> None:
    with pytest.raises(LessonError, match=field):
        _check(_lesson(**{field: value}))


def test_newline_and_tab_are_allowed() -> None:
    result = _check(_lesson(explanation="Line one\n\tline two"))
    assert result["explanation"] == "Line one\n\tline two"


def test_control_char_drops_practice_item() -> None:
    practice = _lesson()["practice"]
    practice[0] = {**practice[0], "prompt": "What makes\x07 ATP?"}
    result = _check(_lesson(practice=practice))
    assert _prompts(result) == BASE_PROMPTS[1:]


def test_over_limit_check_question_is_dropped() -> None:
    extra = {"concept_id": "c1", "question": "x" * 2001, "choices": ["A", "B"], "answer_index": 0}
    result = _check(_lesson(check=[*_lesson()["check"], extra]))
    assert [item["question"] for item in result["check"]] == ["Which organelle makes ATP?"]


_DROPPED_PRACTICE = [
    pytest.param(
        {"type": "choice", "prompt": "Pick", "choices": ["Only"], "answer_index": 0},
        id="choice_few_options",
    ),
    pytest.param(
        {"type": "choice", "prompt": "Pick", "choices": ["A", "B"], "answer_index": 2},
        id="choice_answer_out_of_range",
    ),
    pytest.param(
        {
            "type": "choice",
            "prompt": "Pick",
            "choices": ["Mito  chondria", " mito chondria ", "Nucleus"],
            "answer_index": 2,
        },
        id="choice_duplicate_options",
    ),
    pytest.param(
        {"type": "choice", "prompt": "Pick", "choices": ["A", "  "], "answer_index": 0},
        id="empty_choice",
    ),
    pytest.param({"type": "gap", "prompt": "Pick the __.", "answers": []}, id="gap_no_answers"),
    pytest.param(
        {"type": "gap", "prompt": "Pick the __.", "answers": ["   "]}, id="gap_empty_answer"
    ),
    pytest.param(
        {
            "type": "gap",
            "prompt": "Powerhouse of the cell (hint: mitochondria) is the __.",
            "answers": ["mitochondria"],
        },
        id="hint_contains_answer",
    ),
    pytest.param(
        {"type": "gap", "prompt": "The mitochondria makes the __.", "answers": ["mitochondria"]},
        id="gap_answer_in_prompt",
    ),
    pytest.param(
        # "his" stands in the word "This".
        {"type": "gap", "prompt": "This is the __ of the cell.", "answers": ["his"]},
        id="gap_answer_inside_a_word",
    ),
    pytest.param({"type": "card", "prompt": "Define ATP", "back": "  "}, id="card_empty_back"),
    pytest.param({"type": "card", "prompt": "   ", "back": "Energy"}, id="empty_prompt"),
    pytest.param({"type": "card", "prompt": "define  atp", "back": "Energy"}, id="prompt_used"),
]


@pytest.mark.parametrize("bad_item", _DROPPED_PRACTICE)
def test_practice_item_dropped_by_rule(bad_item: dict[str, Any]) -> None:
    result = _check(_lesson(practice=[*_lesson()["practice"], bad_item]))
    assert _prompts(result) == BASE_PROMPTS


_DROPPED_CHECK = [
    pytest.param({"choices": ["Only"], "answer_index": 0}, id="choice_few_options"),
    pytest.param({"choices": ["A", "B"], "answer_index": 2}, id="choice_answer_out_of_range"),
    pytest.param(
        {"choices": ["Mito  chondria", "mito chondria"], "answer_index": 0},
        id="choice_duplicate_options",
    ),
]


@pytest.mark.parametrize("bad_question", _DROPPED_CHECK)
def test_check_question_dropped_by_choice_rule(bad_question: dict[str, Any]) -> None:
    bad = {"concept_id": "c1", "question": "Which one?", **bad_question}
    result = _check(_lesson(check=[*_lesson()["check"], bad]))
    assert [item["question"] for item in result["check"]] == ["Which organelle makes ATP?"]


def test_check_question_of_unknown_concept_is_dropped() -> None:
    other = {"concept_id": "c9", "question": "Other?", "choices": ["A", "B"], "answer_index": 0}
    result = _check(_lesson(check=[*_lesson()["check"], other]))
    assert [item["question"] for item in result["check"]] == ["Which organelle makes ATP?"]


def test_lesson_without_practice_left_raises() -> None:
    with pytest.raises(LessonError, match="practice"):
        _check(_lesson(practice=[{"type": "card", "prompt": "x", "back": ""}]))


def test_lesson_without_check_left_raises() -> None:
    with pytest.raises(LessonError, match="check"):
        _check(_lesson(check=[]))


def test_practice_keeps_at_most_ten() -> None:
    practice = [{"type": "card", "prompt": f"Card {i}", "back": "b"} for i in range(12)]
    result = _check(_lesson(practice=practice))
    assert len(result["practice"]) == 10


def test_check_keeps_at_most_five() -> None:
    check = [
        {"concept_id": "c1", "question": f"Question {i}", "choices": ["A", "B"], "answer_index": 0}
        for i in range(7)
    ]
    result = _check(_lesson(check=check))
    assert len(result["check"]) == 5


def test_choice_order_depends_only_on_text() -> None:
    base = _check(_lesson())
    reordered = _lesson()
    reordered["practice"][0] = {
        "type": "choice",
        "prompt": "What makes ATP?",
        "choices": ["Ribosome", "Nucleus", "Mitochondria"],
        "answer_index": 2,
    }
    assert _check(reordered)["practice"][0]["choices"] == base["practice"][0]["choices"]
    assert _check(_lesson()) == base


PRACTICE_CHOICES = ["Mitochondria", "Nucleus", "Ribosome"]
CHECK_CHOICES = ["Mitochondria", "Nucleus"]


@pytest.mark.parametrize("practice_order", list(itertools.permutations(PRACTICE_CHOICES)))
@pytest.mark.parametrize("check_order", list(itertools.permutations(CHECK_CHOICES)))
def test_answer_index_follows_its_choice(
    practice_order: tuple[str, ...], check_order: tuple[str, ...]
) -> None:
    # The input index points at Mitochondria in each order, so a kept raw index misses in some orders.
    lesson = _lesson()
    lesson["practice"][0] = {
        "type": "choice",
        "prompt": "What makes ATP?",
        "choices": list(practice_order),
        "answer_index": practice_order.index("Mitochondria"),
    }
    lesson["check"][0] = {
        "concept_id": "c1",
        "question": "Which organelle makes ATP?",
        "choices": list(check_order),
        "answer_index": check_order.index("Mitochondria"),
    }
    result = _check(lesson)
    practice = result["practice"][0]
    assert practice["choices"][practice["answer_index"]] == "Mitochondria"
    check = result["check"][0]
    assert check["choices"][check["answer_index"]] == "Mitochondria"
