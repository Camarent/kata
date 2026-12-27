"""Exam-mode analysis reply: validation (parse_analysis) and read-only matching (match_analysis)."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_core.exam_mode import matching
from kata_core.exam_mode.matching import (
    ExamAnalysisError,
    match_analysis,
    parse_analysis,
    short_name,
)
from kata_core.storage.concepts import create_concept
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.scratch_db import ScratchDatabase


@pytest.fixture
def example_cfg() -> Config:
    return load_config(EXAMPLE_PATH)


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _counts(conn: psycopg.Connection[Any]) -> tuple[int, int, int]:
    counts: list[int] = []
    for table in ("categories", "topics", "concepts"):
        row = conn.execute(f"SELECT count(*) FROM {table}").fetchone()
        assert row is not None
        counts.append(int(row[0]))
    return counts[0], counts[1], counts[2]


def _shared_topic(conn: psycopg.Connection[Any]) -> int:
    category = ensure_category(conn, "exam-matching-tests")
    return ensure_topic(conn, category, "Exam Topic", owner_user_id=None)


def test_parse_accepts_the_shape(example_cfg: Config) -> None:
    parsed = parse_analysis(
        {
            "topic": " Exam Topic ",
            "concepts": [" Ownership ", "Borrowing"],
            "outcome": "likely_wrong",
        },
        example_cfg,
    )
    assert parsed == {
        "topic": "Exam Topic",
        "concepts": ["Ownership", "Borrowing"],
        "outcome": "likely_wrong",
    }


def test_parse_bad_outcome_becomes_unsure(example_cfg: Config) -> None:
    parsed = parse_analysis({"topic": None, "concepts": [], "outcome": "maybe"}, example_cfg)
    assert parsed["outcome"] == "unsure"
    assert parsed["topic"] is None


def test_parse_shortens_over_long_name_at_a_word(example_cfg: Config) -> None:
    long_name = "word " * 20
    parsed = parse_analysis(
        {"topic": "y" * 81, "concepts": [long_name, "Short"], "outcome": "unsure"}, example_cfg
    )
    assert parsed["topic"] == "y" * 80
    assert parsed["concepts"] == [" ".join(["word"] * 16), "Short"]


def test_parse_dedupes_names_after_shortening(example_cfg: Config) -> None:
    prefix = "word " * 19
    parsed = parse_analysis(
        {"concepts": [prefix + "gamma", prefix + "delta"], "outcome": "unsure"}, example_cfg
    )
    assert parsed["concepts"] == [" ".join(["word"] * 16)]


@pytest.mark.parametrize(
    ("text", "limit", "expected"),
    [
        pytest.param("ab cd", 5, "ab cd", id="fits-unchanged"),
        pytest.param("aaa bbb ccc", 7, "aaa bbb", id="cut-before-a-space"),
        pytest.param("aaa bbb ccc", 6, "aaa", id="cut-inside-a-word"),
        pytest.param("abcdefgh", 3, "abc", id="hard-cut-one-long-word"),
        pytest.param("alpha, beta", 7, "alpha", id="strip-trailing-punctuation"),
        pytest.param("C++", 3, "C++", id="fits-keeps-punctuation"),
        pytest.param("", 0, "", id="empty"),
    ],
)
def test_short_name_cuts_at_a_word_boundary(text: str, limit: int, expected: str) -> None:
    assert short_name(text, limit) == expected


def test_short_name_strips_junk_without_a_regex() -> None:
    # An end-anchored junk regex is quadratic on a long junk run (CodeQL py/polynomial-redos).
    assert not hasattr(matching, "_TRAILING_JUNK")


@pytest.mark.parametrize(
    ("text", "limit", "expected"),
    [
        pytest.param("word!_ \u2014\nxxxxxxxx", 9, "word", id="punctuation-underscore-newline"),
        pytest.param("caf\u00e9\u00b2!!!!", 6, "caf\u00e9\u00b2", id="keeps-unicode-alphanumerics"),
        pytest.param("ab cd\nxyz", 6, "ab", id="newline-before-the-cut"),
    ],
)
def test_short_name_strips_the_cut_end(text: str, limit: int, expected: str) -> None:
    assert short_name(text, limit) == expected


def test_parse_keeps_name_at_the_limit(example_cfg: Config) -> None:
    parsed = parse_analysis({"concepts": ["x" * 80], "outcome": "unsure"}, example_cfg)
    assert parsed["concepts"] == ["x" * 80]


def test_parse_rejects_control_characters(example_cfg: Config) -> None:
    with pytest.raises(ExamAnalysisError):
        parse_analysis({"concepts": ["bad\x00name"], "outcome": "unsure"}, example_cfg)
    with pytest.raises(ExamAnalysisError):
        parse_analysis({"topic": "tab\there", "concepts": [], "outcome": "unsure"}, example_cfg)


def test_parse_rejects_non_object_and_non_string_names(example_cfg: Config) -> None:
    with pytest.raises(ExamAnalysisError):
        parse_analysis(["not", "an", "object"], example_cfg)
    with pytest.raises(ExamAnalysisError):
        parse_analysis({"concepts": [42], "outcome": "unsure"}, example_cfg)


def test_parse_keeps_at_most_twenty_names(example_cfg: Config) -> None:
    names = [f"concept {i}" for i in range(30)]
    parsed = parse_analysis({"concepts": names, "outcome": "unsure"}, example_cfg)
    assert parsed["concepts"] == names[:20]


def test_parse_validates_names_past_the_cap(example_cfg: Config) -> None:
    names = [f"concept {i}" for i in range(20)] + ["bad\x00name"]
    with pytest.raises(ExamAnalysisError):
        parse_analysis({"concepts": names, "outcome": "unsure"}, example_cfg)


def test_match_known_topic_and_concept(conn: psycopg.Connection[Any], example_cfg: Config) -> None:
    user = _user(conn, "matcher-known")
    topic_id = _shared_topic(conn)
    concept_id = create_concept(conn, topic_id, "Ownership", owner_user_id=None)
    parsed = parse_analysis(
        {"topic": "EXAM TOPIC", "concepts": ["ownership"], "outcome": "likely_right"}, example_cfg
    )
    result = match_analysis(conn, user, parsed)
    assert result.topic_id == topic_id
    assert result.proposed_topic is None
    assert result.concept_ids == [concept_id]
    assert result.proposed_names == []
    assert result.outcome == "likely_right"


def test_unknown_concept_becomes_proposed_name(
    conn: psycopg.Connection[Any], example_cfg: Config
) -> None:
    user = _user(conn, "matcher-unknown-concept")
    topic_id = _shared_topic(conn)
    parsed = parse_analysis(
        {"topic": "Exam Topic", "concepts": ["Lifetimes"], "outcome": "unsure"}, example_cfg
    )
    result = match_analysis(conn, user, parsed)
    assert result.topic_id == topic_id
    assert result.concept_ids == []
    assert result.proposed_names == ["Lifetimes"]


def test_unknown_topic_gives_proposed_topic(
    conn: psycopg.Connection[Any], example_cfg: Config
) -> None:
    user = _user(conn, "matcher-unknown-topic")
    parsed = parse_analysis(
        {"topic": "Brand New Topic", "concepts": ["Alpha"], "outcome": "likely_wrong"}, example_cfg
    )
    result = match_analysis(conn, user, parsed)
    assert result.topic_id is None
    assert result.proposed_topic == "Brand New Topic"
    assert result.concept_ids == []
    assert result.proposed_names == ["Alpha"]


def test_match_is_read_only(conn: psycopg.Connection[Any], example_cfg: Config) -> None:
    user = _user(conn, "matcher-read-only")
    _shared_topic(conn)
    before = _counts(conn)
    parsed = parse_analysis(
        {"topic": "Missing Topic", "concepts": ["Missing Concept", "Another"], "outcome": "unsure"},
        example_cfg,
    )
    match_analysis(conn, user, parsed)
    assert _counts(conn) == before


def test_match_known_topic_unknown_concept_is_read_only(
    conn: psycopg.Connection[Any], example_cfg: Config
) -> None:
    user = _user(conn, "matcher-read-only-concepts")
    topic_id = _shared_topic(conn)
    create_concept(conn, topic_id, "Ownership", owner_user_id=None)
    before = _counts(conn)
    parsed = parse_analysis(
        {"topic": "Exam Topic", "concepts": ["Ownership", "Lifetimes"], "outcome": "unsure"},
        example_cfg,
    )
    result = match_analysis(conn, user, parsed)
    assert result.topic_id == topic_id
    assert result.proposed_names == ["Lifetimes"]
    assert _counts(conn) == before
