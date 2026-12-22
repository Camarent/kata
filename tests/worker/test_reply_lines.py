"""Shared line-format helpers: tagged lines, field splitting, optional text and label stripping."""

from __future__ import annotations

import pytest
from kata_worker.reply_lines import (
    BadLine,
    optional_text,
    require_fields,
    split_fields,
    strip_label,
    tagged_lines,
)


def test_tagged_lines_yields_each_tagged_line_with_stripped_parts() -> None:
    text = "TAG:  alpha | beta  \nOTHER: gamma"

    assert list(tagged_lines(text)) == [("TAG", "alpha | beta"), ("OTHER", "gamma")]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("", []),
        ("   \n\n", []),
        ("```\nTAG: alpha\n```", [("TAG", "alpha")]),
        ("prose with no colon at all", []),
    ],
    ids=["empty", "blank_lines", "fence_lines_skipped", "no_colon_skipped"],
)
def test_tagged_lines_skips_blank_fence_and_colonless_lines(
    text: str, expected: list[tuple[str, str]]
) -> None:
    assert list(tagged_lines(text)) == expected


def test_tagged_lines_keeps_a_tag_with_an_empty_body() -> None:
    assert list(tagged_lines("TAG:")) == [("TAG", "")]


def test_split_fields_default_splits_on_a_spaced_pipe() -> None:
    assert split_fields(" a | b | c ") == ["a", "b", "c"]


def test_split_fields_default_keeps_a_double_pipe_inside_one_field() -> None:
    assert split_fields("a || b") == ["a || b"]


def test_split_fields_with_separator_splits_on_that_text() -> None:
    assert split_fields("a|b|c", "|") == ["a", "b", "c"]


def test_split_fields_keeps_empty_fields() -> None:
    assert split_fields("a;;b", ";") == ["a", "", "b"]


def test_split_fields_default_keeps_empty_middle_field() -> None:
    assert split_fields("a | | b") == ["a", "", "b"]


def test_split_fields_keeps_a_bare_pipe_at_the_end_of_the_last_field() -> None:
    assert split_fields("a | b | c|") == ["a", "b", "c|"]


def test_split_fields_keeps_an_unspaced_pipeline_inside_the_middle_field() -> None:
    assert split_fields("x | cat f|grep y | z") == ["x", "cat f|grep y", "z"]


def test_split_fields_bare_pipes_split_with_and_without_separator() -> None:
    assert split_fields("a|b|c") == ["a", "b", "c"]
    assert split_fields("a|b|c", "|") == ["a", "b", "c"]


def test_split_fields_double_pipe_stays_one_field_with_separator_pipe() -> None:
    assert split_fields("a || b", "|") == ["a || b"]


def test_require_fields_returns_exactly_the_count_of_non_empty_fields() -> None:
    assert require_fields("x | y | z", 3) == ["x", "y", "z"]


@pytest.mark.parametrize(
    ("body", "count", "separator"),
    [
        ("x | y", 3, None),
        ("x | y | z | w", 3, None),
        ("x | | z", 3, None),
        ("x||z", 3, "|"),
        ("", 1, None),
    ],
    ids=["too_few", "too_many", "empty_middle", "empty_field_with_separator", "empty_body"],
)
def test_require_fields_raises_bad_line_for_garbled_input(
    body: str, count: int, separator: str | None
) -> None:
    with pytest.raises(BadLine):
        require_fields(body, count, separator)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("  text ", "text"),
        ("", None),
        ("   ", None),
        ("null", None),
        ("NULL", None),
        ("Null", None),
    ],
    ids=["kept", "empty", "blank", "null", "upper_null", "mixed_null"],
)
def test_optional_text_returns_none_for_empty_and_null(value: str, expected: str | None) -> None:
    assert optional_text(value) == expected


@pytest.mark.parametrize(
    ("value", "label", "expected"),
    [
        ("Point: first", "point", "first"),
        ("POINT:first", "Point", "first"),
        ("first", "point", "first"),
        ("Other: first", "point", "Other: first"),
    ],
    ids=["lower_label", "upper_label", "no_label", "other_label_kept"],
)
def test_strip_label_drops_one_leading_label_in_any_case(
    value: str, label: str, expected: str
) -> None:
    assert strip_label(value, label) == expected
