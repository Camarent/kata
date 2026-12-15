"""The core quiz reply reader and the worker parse_model_json read the same replies the same way."""

from __future__ import annotations

import pytest
from kata_core.quiz.questions import QuizShapeError, _load_reply
from kata_worker.json_repair import ReplyJsonError, parse_model_json

FENCE = "```"
REPLIES = [
    '{"questions": [{"question": "q"}]}',
    f'{FENCE}json\n{{"questions": []}}\n{FENCE}',
    f'{FENCE}\n{{"questions": []}}{FENCE}',
    f'{FENCE}json\n{{"questions": []}}',
    '{"questions": [{"question": "a ] b"}',
    '{"questions": [{"question": "q", "quote": "x"]}',
    '{"questions": [{"quote": "say ] now", "question": "q"]}',
    '{"questions": [{"quote": "say \\"]\\" now"}',
    f'{FENCE}json\n{{"questions": [1, 2',
    "[1, 2",
    "not json",
    f"{FENCE}json\nnot json\n{FENCE}",
    "",
    "[" * 100000,
]


@pytest.mark.parametrize("reply", REPLIES, ids=[f"reply-{index}" for index in range(len(REPLIES))])
def test_core_and_worker_read_the_same_data(reply: str) -> None:
    try:
        worker_data, _repaired = parse_model_json(reply)
    except ReplyJsonError:
        with pytest.raises(QuizShapeError):
            _load_reply(reply)
        return
    assert _load_reply(reply) == worker_data
