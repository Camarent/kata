"""quiz.questions: a fenced reply is read, a missing closer is repaired once, garbage still raises."""

from __future__ import annotations

import json
from typing import Any

import pytest
from kata_core.quiz.questions import QuizShapeError, parse_questions

SOURCE = (
    "Mitosis divides one cell into two identical daughter cells during growth.\n\n"
    "Meiosis makes gametes."
)
FENCE = "```"


def _item() -> dict[str, Any]:
    return {
        "question": "What does mitosis produce during growth?",
        "choices": ["Two identical cells", "Gametes", "One larger cell"],
        "answer_index": 0,
        "quote": "divides one cell into two identical daughter cells",
    }


def _raw() -> str:
    return json.dumps({"questions": [_item()]})


def test_json_fenced_reply_is_accepted() -> None:
    raw = f"{FENCE}json\n{_raw()}\n{FENCE}"
    assert parse_questions(raw, SOURCE) == [_item()]


def test_bare_fenced_reply_without_trailing_newline_is_accepted() -> None:
    raw = f"{FENCE}\n{_raw()}\n{FENCE}"
    assert parse_questions(raw, SOURCE) == [_item()]


def test_fence_without_closing_line_is_accepted() -> None:
    raw = f"{FENCE}json\n{_raw()}"
    assert parse_questions(raw, SOURCE) == [_item()]


def test_unfenced_reply_still_works() -> None:
    assert parse_questions(_raw(), SOURCE) == [_item()]


def test_fenced_reply_with_missing_closers_is_accepted() -> None:
    complete = _raw()
    truncated = complete[: -len("]}")]
    raw = f"{FENCE}json\n{truncated}\n{FENCE}"
    assert parse_questions(raw, SOURCE) == [_item()]


def test_reply_with_missing_closers_is_accepted_once() -> None:
    truncated = _raw()[: -len("]}")]
    assert parse_questions(truncated, SOURCE) == [_item()]


@pytest.mark.parametrize(
    "raw",
    ["not json at all", f"{FENCE}json\nnot json\n{FENCE}", '{"questions": [', ""],
    ids=["plain-text", "fenced-text", "unclosed-with-no-valid-repair", "empty"],
)
def test_garbage_raises_shape_error(raw: str) -> None:
    with pytest.raises(QuizShapeError):
        parse_questions(raw, SOURCE)
