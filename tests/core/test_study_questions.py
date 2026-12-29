"""Question type choice (L12) and the rewrite cache: choice rules, cache hit, owner, bad lines."""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.study.asks import REWRITE, STUDY_QUICK, Ask
from kata_core.study.lines import parse_reply
from kata_core.study.prompts import LINE_FIELDS, REWRITE_PROMPT_VERSION
from kata_core.study.questions import (
    CachedRewrite,
    RewriteQueued,
    StoredQuestion,
    apply_reply,
    QTYPES,
    choose_type,
    question_for,
)
from support.concepts import seed_concept
from support.scratch_db import ScratchDatabase


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def _point(
    conn: psycopg.Connection[Any], concept_user: int, owner: int | None, qtype: str = "why"
) -> int:
    concept = seed_concept(conn, "Lease", concept_user)
    point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key, "
        "owner_user_id) VALUES (%s, 'Why a lease?', 'a', 'core', %s, %s, %s) RETURNING id",
        (concept, qtype, f"k-{owner}-{qtype}", owner),
    ).fetchone()
    assert point is not None
    point_id: int = point[0]
    return point_id


def _ask(point_id: int, user_id: int, qtype: str) -> Ask:
    return Ask(
        job_id=1,
        user_id=user_id,
        task_class=STUDY_QUICK,
        purpose=REWRITE,
        prompt="p",
        ref_ids={"point": point_id, "qtype": QTYPES.index(qtype)},
    )


def _study_ask_jobs(conn: psycopg.Connection[Any]) -> int:
    row = conn.execute("SELECT count(*) FROM jobs WHERE kind = 'study.ask'").fetchone()
    assert row is not None
    return int(row[0])


def _cache_rows(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT point_id, qtype, owner_user_id, text, prompt_version FROM study_question_cache"
    ).fetchall()


def test_no_history_picks_recall_by_default() -> None:
    choice = choose_type("why", [])
    assert (choice.qtype, choice.reason) == ("recall", "recall_default")


def test_two_of_last_three_recall_correct_picks_stored_type() -> None:
    choice = choose_type("why", ["wrong", "correct", "correct"])
    assert (choice.qtype, choice.reason) == ("why", "recall_mastered")


def test_only_last_three_recall_attempts_count() -> None:
    # Two correct answers exist, but only the last three count: one of them is correct.
    choice = choose_type("why", ["correct", "correct", "wrong", "wrong"])
    assert (choice.qtype, choice.reason) == ("recall", "recall_default")


def test_recall_stored_type_never_counts_as_mastered() -> None:
    choice = choose_type("recall", ["correct", "correct", "correct"])
    assert (choice.qtype, choice.reason) == ("recall", "recall_default")


def test_retest_after_failed_recall_uses_stored_type() -> None:
    choice = choose_type("why", [], failed_qtype="recall")
    assert (choice.qtype, choice.reason) == ("why", "retest_other_type")


def test_retest_after_failed_stored_type_falls_back_to_recall() -> None:
    choice = choose_type("why", ["correct", "correct"], failed_qtype="why")
    assert (choice.qtype, choice.reason) == ("recall", "retest_other_type")


def test_retest_with_no_other_type_falls_back_to_why() -> None:
    choice = choose_type("recall", [], failed_qtype="recall")
    assert (choice.qtype, choice.reason) == ("why", "retest_fallback")


def test_unknown_question_type_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        point = _point(conn, user, None)
        with pytest.raises(ValueError, match="question type"):
            question_for(conn, user, point, "guess")


def test_stored_type_returns_stored_question_without_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        point = _point(conn, user, None, qtype="why")
        result = question_for(conn, user, point, "why")
        assert result == StoredQuestion(text="Why a lease?")
        assert _study_ask_jobs(conn) == 0


def test_missing_rewrite_queues_one_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        point = _point(conn, user, None, qtype="why")
        result = question_for(conn, user, point, "recall")
        assert isinstance(result, RewriteQueued)
        assert _study_ask_jobs(conn) == 1


def test_cache_hit_returns_rewrite_and_makes_no_new_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        point = _point(conn, user, None, qtype="why")
        apply_reply(
            conn,
            _ask(point, user, "recall"),
            parse_reply(
                "QUESTION|What does a lease grant?|a time-limited lock", LINE_FIELDS[REWRITE]
            ).lines,
        )
        before = _study_ask_jobs(conn)
        result = question_for(conn, user, point, "recall")
        assert result == CachedRewrite(text="What does a lease grant?")
        assert _study_ask_jobs(conn) == before


def test_cache_row_from_another_prompt_version_is_a_miss(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        point = _point(conn, user, None, qtype="why")
        conn.execute(
            "INSERT INTO study_question_cache (point_id, qtype, owner_user_id, text, prompt_version) "
            "VALUES (%s, 'recall', NULL, 'old', 'study.rewrite.v0')",
            (point,),
        )
        result = question_for(conn, user, point, "recall")
        assert isinstance(result, RewriteQueued)


def test_public_point_rewrite_is_stored_with_null_owner(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        point = _point(conn, user, None, qtype="why")
        lines = parse_reply("QUESTION|What is a lease?|a timed lock", LINE_FIELDS[REWRITE]).lines
        apply_reply(conn, _ask(point, user, "recall"), lines)
        assert _cache_rows(conn) == [
            (point, "recall", None, "What is a lease?", REWRITE_PROMPT_VERSION)
        ]


def test_private_point_rewrite_carries_its_owner(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        point = _point(conn, owner, owner, qtype="why")
        lines = parse_reply("QUESTION|What is a lease?|a timed lock", LINE_FIELDS[REWRITE]).lines
        apply_reply(conn, _ask(point, owner, "recall"), lines)
        assert _cache_rows(conn) == [
            (point, "recall", owner, "What is a lease?", REWRITE_PROMPT_VERSION)
        ]


def test_private_point_is_invisible_to_another_user(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        other = _user(conn, "bob")
        point = _point(conn, owner, owner, qtype="why")
        with pytest.raises(ValueError, match="not visible"):
            question_for(conn, other, point, "recall")


def test_bad_reply_lines_are_dropped_and_first_good_line_is_stored(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        point = _point(conn, user, None, qtype="why")
        raw = "no pipe here\nQUESTION||empty question\nquestion|lower case|x\nQUESTION|Why?|because"
        lines = parse_reply(raw, LINE_FIELDS[REWRITE]).lines
        apply_reply(conn, _ask(point, user, "recall"), lines)
        assert [row[3] for row in _cache_rows(conn)] == ["Why?"]


def test_reply_with_only_bad_lines_stores_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        point = _point(conn, user, None, qtype="why")
        lines = parse_reply("garbage\nQUESTION||only an answer", LINE_FIELDS[REWRITE]).lines
        apply_reply(conn, _ask(point, user, "recall"), lines)
        assert _cache_rows(conn) == []
