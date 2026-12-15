"""JSON reply repair: missing closers are added once, brackets in strings are ignored, junk stays an error."""

from __future__ import annotations

import pytest
from kata_worker.json_repair import ReplyJsonError, parse_model_json


def test_reply_missing_closers_is_repaired_in_reverse_order() -> None:
    reply = '{"items": [{"title": "a"}'

    data, repaired = parse_model_json(reply)

    assert data == {"items": [{"title": "a"}]}
    assert repaired is True


def test_reply_missing_deep_closers_is_repaired_in_reverse_order() -> None:
    reply = '{"a": [{"b": [2'

    data, repaired = parse_model_json(reply)

    assert data == {"a": [{"b": [2]}]}
    assert repaired is True


def test_reply_nested_too_deep_for_the_decoder_is_an_error_not_a_crash() -> None:
    reply = "[" * 100_000

    with pytest.raises(ReplyJsonError):
        parse_model_json(reply)


def test_reply_missing_only_square_bracket_is_repaired() -> None:
    reply = '[{"a": 1}'

    data, repaired = parse_model_json(reply)

    assert data == [{"a": 1}]
    assert repaired is True


def test_reply_missing_bracket_before_outer_closer_is_repaired_in_place() -> None:
    reply = '{"items": [{"a": 1}}'

    data, repaired = parse_model_json(reply)

    assert data == {"items": [{"a": 1}]}
    assert repaired is True


def test_fenced_reply_is_unwrapped_and_parsed() -> None:
    reply = '```json\n{"a": 1}\n```'

    data, repaired = parse_model_json(reply)

    assert data == {"a": 1}
    assert repaired is False


def test_fenced_truncated_reply_is_repaired() -> None:
    reply = '```json\n{"a": [1]\n```'

    data, repaired = parse_model_json(reply)

    assert data == {"a": [1]}
    assert repaired is True


def test_valid_reply_is_not_marked_repaired() -> None:
    data, repaired = parse_model_json('{"category": "web", "topic": "tcp"}')

    assert data == {"category": "web", "topic": "tcp"}
    assert repaired is False


def test_brackets_inside_a_string_value_are_not_counted() -> None:
    reply = '{"text": "a [b {c"'

    data, repaired = parse_model_json(reply)

    assert data == {"text": "a [b {c"}
    assert repaired is True


def test_escaped_quote_inside_a_string_does_not_end_the_string() -> None:
    reply = '{"text": "say \\"[hi\\""'

    data, repaired = parse_model_json(reply)

    assert data == {"text": 'say "[hi"'}
    assert repaired is True


def test_reply_truncated_mid_string_stays_invalid() -> None:
    with pytest.raises(ReplyJsonError):
        parse_model_json('{"a": "abc')


def test_reply_error_message_holds_no_reply_text() -> None:
    reply = '{"secret": "hunter2" nope'

    with pytest.raises(ReplyJsonError) as caught:
        parse_model_json(reply)

    assert "hunter2" not in str(caught.value)
    assert "nope" not in str(caught.value)
