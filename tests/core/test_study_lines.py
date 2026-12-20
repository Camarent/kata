"""Pure parser for model replies: KIND|field|... lines, with a count of dropped lines."""

from __future__ import annotations

from kata_core.study.lines import ParsedLine, parse_reply

COUNTS = {"ANSWER": 2, "NOTE": 1}


def test_blank_lines_are_skipped_and_not_counted():
    # Arrange
    reply = "\n   \nANSWER|a|b\n\n"

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.lines == (ParsedLine(kind="ANSWER", fields=("a", "b")),)
    assert result.dropped == 0


def test_code_fence_lines_are_skipped_and_not_counted():
    # Arrange
    reply = "```\nANSWER|a|b\n```text\nNOTE|x\n```"

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.lines == (
        ParsedLine(kind="ANSWER", fields=("a", "b")),
        ParsedLine(kind="NOTE", fields=("x",)),
    )
    assert result.dropped == 0


def test_line_without_pipe_is_dropped_and_counted():
    # Arrange
    reply = "just some prose\nNOTE|kept"

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.lines == (ParsedLine(kind="NOTE", fields=("kept",)),)
    assert result.dropped == 1


def test_lowercase_kind_is_dropped_and_counted():
    # Arrange
    reply = "answer|a|b\nNOTE|kept"

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.lines == (ParsedLine(kind="NOTE", fields=("kept",)),)
    assert result.dropped == 1


def test_unknown_kind_is_dropped_and_counted():
    # Arrange
    reply = "QUIZ|a|b\nNOTE|kept"

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.dropped == 1
    assert [line.kind for line in result.lines] == ["NOTE"]


def test_line_with_too_few_fields_is_dropped_and_counted():
    # Arrange
    reply = "ANSWER|only one"

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.lines == ()
    assert result.dropped == 1


def test_extra_spaces_around_kind_and_fields_are_trimmed():
    # Arrange
    reply = "   ANSWER  |   first   |  second  "

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.lines == (ParsedLine(kind="ANSWER", fields=("first", "second")),)


def test_last_text_field_keeps_further_pipes():
    # Arrange
    reply = "ANSWER|left|a|b|c"

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.lines == (ParsedLine(kind="ANSWER", fields=("left", "a|b|c")),)


def test_json_reply_parses_to_zero_lines_and_counts_every_drop():
    # Arrange
    reply = '{\n  "kind": "ANSWER",\n  "text": "pick a|b",\n  "items": [\n    1\n  ]\n}\n'

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.lines == ()
    assert result.dropped == 7


def test_json_reply_on_one_line_parses_to_zero_lines():
    # Arrange
    reply = '{"kind": "ANSWER", "text": "a|b|c"}'

    # Act
    result = parse_reply(reply, COUNTS)

    # Assert
    assert result.lines == ()
    assert result.dropped == 1
