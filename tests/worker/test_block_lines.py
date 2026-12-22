"""Multi-line fields and NONE replies, through the public parsers of the exam, quiz and source_read handlers."""

from __future__ import annotations

import json

import pytest
from kata_worker.handlers.exam_mode_extract import parse_page_reply
from kata_worker.handlers.exam_mode_import import parse_import_reply
from kata_worker.handlers.quiz import lines_to_quiz_json
from kata_worker.handlers.source_read import parse_concepts

CODE_QUESTION = "Given the code:\nx = 1\nprint(x + 1)\nWhat is printed?"


@pytest.mark.parametrize(
    "reply",
    ["NONE", "NONE:", "NONE: no question on this page"],
    ids=["bare", "colon", "colon-text"],
)
def test_exam_page_none_reply_gives_no_questions(reply: str) -> None:
    assert parse_page_reply(reply) == []


@pytest.mark.parametrize("reply", ["NONE", "NONE:"], ids=["bare", "colon"])
def test_source_read_none_reply_gives_no_concepts(reply: str) -> None:
    assert parse_concepts(reply) == []


def test_exam_page_keeps_multi_line_question() -> None:
    reply = f"Q: {CODE_QUESTION}\nCHOICE: 1\nPICKED: 2\nCHOICE: 3"
    [question] = parse_page_reply(reply)
    assert question["question"] == CODE_QUESTION
    assert question["choices"] == ["1", "2", "3"]
    assert question["picked"] == 1


def test_exam_import_keeps_multi_line_question() -> None:
    reply = f"TITLE: Unit 1\nQ: {CODE_QUESTION}\nCHOICE: 1\nCHOICE: 2\nANSWER: 2"
    parsed = parse_import_reply(reply)
    assert parsed["title"] == "Unit 1"
    [question] = parsed["questions"]
    assert question["question"] == CODE_QUESTION
    assert question["answer"] == "2"


def test_quiz_keeps_multi_line_question() -> None:
    reply = f"Q: {CODE_QUESTION}\nCHOICE: 1\nRIGHT: 2\nCHOICE: 3\nQUOTE: print(x + 1)"
    [question] = json.loads(lines_to_quiz_json(reply))["questions"]
    assert question["question"] == CODE_QUESTION
    assert question["choices"] == ["1", "2", "3"]
    assert question["answer_index"] == 1


def test_exam_page_keeps_blank_line_inside_question() -> None:
    [question] = parse_page_reply("Q: a\n\nb\nCHOICE: 1\nCHOICE: 2")
    assert question["question"] == "a\n\nb"


def test_exam_page_keeps_two_line_choice_whole() -> None:
    reply = "Q: Pick one\nCHOICE: first part\nsecond part\nCHOICE: other"
    [question] = parse_page_reply(reply)
    assert question["choices"] == ["first part\nsecond part", "other"]


def test_exam_import_does_not_append_text_after_blank_line_following_answer() -> None:
    reply = (
        "Q: Which?\nCHOICE: a\nCHOICE: b\nANSWER: a\n\nTrailing note that is not part of the answer"
    )
    [question] = parse_import_reply(reply)["questions"]
    assert question["answer"] == "a"


def test_exam_import_keeps_indented_untagged_line_that_looks_like_a_tag() -> None:
    reply = "Q: What?\n    key: v\nCHOICE: a\nCHOICE: b\nANSWER: a"
    [question] = parse_import_reply(reply)["questions"]
    assert question["question"] == "What?\n    key: v"


def test_exam_import_title_does_not_continue_onto_untagged_line() -> None:
    reply = "TITLE: Unit 1\nsome prose\nQ: Which?\nCHOICE: a\nCHOICE: b\nANSWER: a"
    assert parse_import_reply(reply)["title"] == "Unit 1"


def test_exam_page_question_text_on_next_line_has_no_leading_newline() -> None:
    [question] = parse_page_reply("Q:\nWhat?\nCHOICE: a\nCHOICE: b")
    assert question["question"] == "What?"


def test_source_read_raises_when_only_line_has_two_fields() -> None:
    with pytest.raises(TypeError):
        parse_concepts("CONCEPT: Linux | shell")


def test_source_read_raises_when_only_concept_line_has_blank_name() -> None:
    with pytest.raises(TypeError):
        parse_concepts("CONCEPT: Linux | shell |")
