"""Size of page text as the relay counts it, and the cuts that keep each part within a budget."""

from __future__ import annotations

import pytest

from kata_core.egress.scanner import scan
from kata_core.text_fit import cut_text, json_bytes, split_text


def test_json_bytes_counts_quotes_and_escapes() -> None:
    assert json_bytes("abc") == 5
    assert json_bytes('"') == 4
    assert json_bytes("\n") == 4


def test_json_bytes_counts_cyrillic_as_two_utf8_bytes_per_letter() -> None:
    assert json_bytes("ж") == 4
    assert json_bytes("жж") == 6


def test_split_text_keeps_a_fitting_text_whole() -> None:
    assert split_text("short text", 100) == ["short text"]


def test_split_text_of_empty_text_is_one_empty_part() -> None:
    assert split_text("", 10) == [""]


def test_split_text_prefers_a_blank_line() -> None:
    parts = split_text("aaa\n\nbbb", 10)

    assert parts == ["aaa\n\n", "bbb"]


def test_split_text_cuts_at_a_line_end_when_no_blank_line_fits() -> None:
    parts = split_text("aaa\nbbbbbb", 9)

    assert parts == ["aaa\n", "bbbbbb"]


def test_split_text_cuts_at_a_space_when_no_line_end_fits() -> None:
    parts = split_text("aaa bbbbbb", 8)

    assert parts == ["aaa ", "bbbbbb"]


def test_split_text_cuts_inside_a_word_when_no_boundary_fits() -> None:
    parts = split_text("abcdefghij", 6)

    assert parts == ["abcd", "efgh", "ij"]


def test_split_text_cuts_one_long_word_into_fitting_parts() -> None:
    word = "x" * 500

    parts = split_text(word, 40)

    assert "".join(parts) == word
    assert len(parts) > 1
    assert all(json_bytes(part) <= 40 for part in parts)


@pytest.mark.parametrize(
    "text",
    [
        'Привет, мир. Это проверка текста на русском языке.\n\nВторой абзац с кавычками " и \\ слэшем.',
        'say "hi"\n"quoted"\n\n\n"more" lines\nand\ttabs',
        "line\n" * 60,
    ],
    ids=["cyrillic", "quotes_and_breaks", "many_lines"],
)
def test_split_text_parts_join_back_and_fit_the_budget(text: str) -> None:
    budget = 30

    parts = split_text(text, budget)

    assert "".join(parts) == text
    assert all(json_bytes(part) <= budget for part in parts)


def test_split_text_rejects_a_budget_too_small_for_one_character() -> None:
    with pytest.raises(ValueError, match="holds no character"):
        split_text("ab", 2)


def test_cut_text_returns_the_first_part_of_split_text() -> None:
    assert cut_text("aaa\n\nbbb", 10) == "aaa\n\n"


def test_cut_text_returns_empty_when_nothing_fits() -> None:
    assert cut_text("abc", 1) == ""


BOUNDARY_SECRET_TEXT = "aa\npassword:\nSECRETVALUE9\nzzzzzzzzzzzz\nyyyyyyyyyyyy\n"
BOUNDARY_SECRET_BUDGET = 28


def test_split_text_keeps_a_password_value_in_the_part_that_holds_its_key() -> None:
    parts = split_text(BOUNDARY_SECRET_TEXT, BOUNDARY_SECRET_BUDGET)
    assert "".join(parts) == BOUNDARY_SECRET_TEXT
    assert any("password:\nSECRETVALUE9" in part for part in parts)
    assert any(scan(part) for part in parts)


def test_split_text_of_a_secret_too_big_for_the_budget_raises() -> None:
    with pytest.raises(ValueError, match="holds no character"):
        split_text(BOUNDARY_SECRET_TEXT, 20)


def test_cut_text_does_not_end_a_part_inside_a_password_match() -> None:
    first = cut_text(BOUNDARY_SECRET_TEXT, BOUNDARY_SECRET_BUDGET)
    assert first == "aa\n"
