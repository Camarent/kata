"""Quiz tested concept: which visible concept a choice question tests, against a real migrated Postgres."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.quiz.tested_concept import find
from kata_core.storage.concepts import create_concept
from kata_core.storage.taxonomy import ensure_category
from support.scratch_db import ScratchDatabase


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _concept(conn: psycopg.Connection[Any], label: str, owner: int | None = None) -> int:
    category_id = ensure_category(conn, "music")
    row = conn.execute(
        "INSERT INTO topics (category_id, label) VALUES (%s, %s) RETURNING id",
        (category_id, label),
    ).fetchone()
    assert row is not None
    return create_concept(conn, int(row[0]), label, owner)


def test_label_in_right_choice_is_found(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    scales = _concept(conn, "Scales")
    hit = find(conn, alice, "Which fingering suits it?", "Use the scales", "nothing here")
    assert hit is not None and hit.concept_id == scales


def test_right_choice_beats_question(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    _concept(conn, "Harmony")
    scales = _concept(conn, "Scales")
    hit = find(conn, alice, "Harmony is asked here", "Scales", "")
    assert hit is not None and hit.concept_id == scales


def test_label_in_question_found_when_choice_has_none(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    harmony = _concept(conn, "Harmony")
    hit = find(conn, alice, "What is Harmony?", "A chord", "")
    assert hit is not None and hit.concept_id == harmony


def test_label_in_quote_found_when_question_and_choice_have_none(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    rhythm = _concept(conn, "Rhythm")
    hit = find(conn, alice, "Which is right?", "A chord", "The rhythm is steady")
    assert hit is not None and hit.concept_id == rhythm


def test_longest_label_wins(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    _concept(conn, "Scales")
    long_label = _concept(conn, "Major scales")
    hit = find(conn, alice, "", "Major scales in C", "")
    assert hit is not None and hit.concept_id == long_label


def test_equal_length_tie_goes_to_lowest_id(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first = _concept(conn, "Chords")
    _concept(conn, "Tempos")
    hit = find(conn, alice, "", "Chords and tempos", "")
    assert hit is not None and hit.concept_id == first


def test_no_hit_gives_none(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    _concept(conn, "Scales")
    assert find(conn, alice, "Unrelated", "Nothing", "Nope") is None


def test_match_is_case_insensitive_and_uses_norm(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    csharp = _concept(conn, "C#")
    hit = find(conn, alice, "", "Play in c#  minor", "")
    assert hit is not None and hit.concept_id == csharp


def test_part_of_a_word_does_not_match(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    _concept(conn, "Scale")
    assert find(conn, alice, "", "Scales are useful", "The scaled model") is None


def test_word_ending_in_label_does_not_match(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    _concept(conn, "Scale")
    assert find(conn, alice, "", "Upscale the tempo", "A rescale") is None


def test_concept_only_another_user_can_see_is_never_returned(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    _concept(conn, "Scales", owner=bob)
    assert find(conn, alice, "", "Scales", "") is None


def test_question_is_searched_before_quote(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    scales = _concept(conn, "Scales")
    _concept(conn, "Rhythm")
    hit = find(conn, alice, "Which scales fit?", "A chord", "The rhythm is steady")
    assert hit is not None and hit.concept_id == scales


def test_label_next_to_sharp_or_plus_does_not_match(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    _concept(conn, "C")
    assert find(conn, alice, "", "Play in C# minor", "") is None
    assert find(conn, alice, "", "Play in C++ fast", "") is None


def test_punctuation_only_label_never_matches(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    _concept(conn, "...")
    assert find(conn, alice, "", "Anything at all", "More text") is None
