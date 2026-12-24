"""Migration 0035 adds the study goal, cold test, transcript and offer tables; checks run against a real Postgres."""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.storage.provision import MIGRATIONS_TABLE, migrate, rollback
from support.scratch_db import ScratchDatabase

VERSION = "0035_study_goals"
NEXT_VERSION = "0036_concept_vectors"
MATCHING_VERSION = "0037_concept_matching"
PREVIOUS_VERSION = "0034_study_core"
PLANNING_BUDGET_VERSION = "0038_drop_planning_budget"
SCAN_BLOCK_WORD_VERSION = "0039_scan_block_word"

# Each case: an INSERT with %(value)s in the CHECK column, a value the CHECK refuses, and one it accepts.
# Named parameters: user, concept, track, transcript come from _seed.
ENUM_CASES = [
    pytest.param(
        "INSERT INTO study_cold_tests (user_id, concept_id, due_on, outcome) "
        "VALUES (%(user)s, %(concept)s, '2026-01-01', %(value)s)",
        "maybe",
        "pass",
        id="study_cold_tests.outcome",
    ),
    pytest.param(
        "INSERT INTO study_transcripts (user_id, status) VALUES (%(user)s, %(value)s)",
        "queued",
        "extracted",
        id="study_transcripts.status",
    ),
    pytest.param(
        "INSERT INTO study_offers (user_id, transcript_id, concept_name, status) "
        "VALUES (%(user)s, %(transcript)s, 'Cell', %(value)s)",
        "accepted_later",
        "dismissed",
        id="study_offers.status",
    ),
]


def _seed(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Insert a user, a track, two concepts and a transcript; return their ids by name."""
    user = conn.execute("INSERT INTO users (name) VALUES ('study-user') RETURNING id").fetchone()
    assert user is not None
    track = conn.execute(
        "INSERT INTO track (user_id, name, deadline) VALUES (%s, 'Biology', '2027-01-01') RETURNING id",
        (user[0],),
    ).fetchone()
    concept = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Cell', 'cell') RETURNING id"
    ).fetchone()
    other = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Membrane', 'membrane') RETURNING id"
    ).fetchone()
    assert track is not None and concept is not None and other is not None
    transcript = conn.execute(
        "INSERT INTO study_transcripts (user_id) VALUES (%s) RETURNING id", (user[0],)
    ).fetchone()
    assert transcript is not None
    return {
        "user": int(user[0]),
        "track": int(track[0]),
        "concept": int(concept[0]),
        "other": int(other[0]),
        "transcript": int(transcript[0]),
    }


def _study_0035_tables(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = 'public' AND table_name IN "
            "('study_goals', 'study_goal_concepts', 'study_cold_tests', 'study_transcripts', 'study_offers')"
        ).fetchall()
    return {row[0] for row in rows}


def _study_0035_columns(db: ScratchDatabase) -> list[tuple[Any, ...]]:
    with db.connect() as conn:
        return conn.execute(
            "SELECT table_name, column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name IN "
            "('study_goals', 'study_goal_concepts', 'study_cold_tests', 'study_transcripts', 'study_offers') "
            "ORDER BY table_name, column_name"
        ).fetchall()


def _kg_and_0034_columns(db: ScratchDatabase) -> list[tuple[Any, ...]]:
    # kg_concept_vectors (0036) and kg_match_questions (0037) are added on purpose, and the 0037
    # columns on kg_ tables too; they are reverted and re-applied around this comparison, so
    # compare every other kg_ table and column.
    with db.connect() as conn:
        return conn.execute(
            "SELECT table_name, column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name NOT IN ('kg_concept_vectors', 'kg_match_questions') "
            "AND NOT (table_name, column_name) IN ("
            "('kg_aliases', 'source_id'), ('kg_aliases', 'kind'), "
            "('kg_edges', 'quote'), ('kg_edges', 'model'), ('kg_edges', 'prompt_version'), ('kg_edges', 'status'), "
            "('kg_merges', 'quote'), ('kg_merges', 'model'), ('kg_merges', 'prompt_version')) "
            "AND (starts_with(table_name, 'kg_') OR table_name IN "
            "('study_attempts', 'study_known', 'study_known_history', 'study_point_state', 'study_profile', "
            "'study_reports', 'study_question_cache', 'study_quizzes', 'study_quiz_items', "
            "'study_misconceptions', 'study_conversations', 'study_turns')) "
            "ORDER BY table_name, column_name"
        ).fetchall()


def _applied_versions(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(f"SELECT version FROM {MIGRATIONS_TABLE}").fetchall()
    return {str(row[0]) for row in rows}


@pytest.mark.parametrize(("sql_text", "bad", "good"), ENUM_CASES)
def test_enum_check_refuses_bad_value_and_accepts_good(
    db: ScratchDatabase, sql_text: str, bad: str, good: str
) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        with pytest.raises(psycopg.errors.CheckViolation):
            with conn.transaction():
                conn.execute(sql_text, {**seed, "value": bad})
        with conn.transaction():
            conn.execute(sql_text, {**seed, "value": good})


def test_offer_refuses_why_longer_than_300_chars_and_accepts_300(db: ScratchDatabase) -> None:
    insert = (
        "INSERT INTO study_offers (user_id, transcript_id, concept_name, why) "
        "VALUES (%(user)s, %(transcript)s, 'Cell', %(why)s)"
    )
    with db.connect() as conn:
        seed = _seed(conn)
        with pytest.raises(psycopg.errors.CheckViolation):
            with conn.transaction():
                conn.execute(insert, {**seed, "why": "x" * 301})
        with conn.transaction():
            conn.execute(insert, {**seed, "why": "x" * 300})


def test_transcript_refuses_negative_chars(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        with pytest.raises(psycopg.errors.CheckViolation):
            with conn.transaction():
                conn.execute(
                    "INSERT INTO study_transcripts (user_id, chars) VALUES (%(user)s, -1)", seed
                )


def test_goal_concept_refuses_duplicate_goal_and_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        goal = conn.execute(
            "INSERT INTO study_goals (user_id, text) VALUES (%(user)s, 'Pass biology') RETURNING id",
            seed,
        ).fetchone()
        assert goal is not None
        insert = "INSERT INTO study_goal_concepts (goal_id, concept_id) VALUES (%s, %s)"
        conn.execute(insert, (goal[0], seed["concept"]))
        with pytest.raises(psycopg.errors.UniqueViolation):
            with conn.transaction():
                conn.execute(insert, (goal[0], seed["concept"]))


def test_goal_concept_refuses_unknown_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        goal = conn.execute(
            "INSERT INTO study_goals (user_id, text) VALUES (%(user)s, 'Pass biology') RETURNING id",
            seed,
        ).fetchone()
        assert goal is not None
        with pytest.raises(psycopg.errors.ForeignKeyViolation):
            with conn.transaction():
                conn.execute(
                    "INSERT INTO study_goal_concepts (goal_id, concept_id) VALUES (%s, 999999)",
                    (goal[0],),
                )


def test_offer_refuses_unknown_transcript(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        with pytest.raises(psycopg.errors.ForeignKeyViolation):
            with conn.transaction():
                conn.execute(
                    "INSERT INTO study_offers (user_id, transcript_id, concept_name) "
                    "VALUES (%(user)s, 999999, 'Cell')",
                    seed,
                )


def test_goal_track_is_cleared_when_track_is_deleted(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        goal = conn.execute(
            "INSERT INTO study_goals (user_id, text, track_id) "
            "VALUES (%(user)s, 'Pass biology', %(track)s) RETURNING id",
            seed,
        ).fetchone()
        assert goal is not None
        conn.execute("DELETE FROM track WHERE id = %(track)s", seed)
        row = conn.execute("SELECT track_id FROM study_goals WHERE id = %s", (goal[0],)).fetchone()
    assert row == (None,)


def test_offer_concept_may_be_null(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        conn.execute(
            "INSERT INTO study_offers (user_id, transcript_id, concept_name) "
            "VALUES (%(user)s, %(transcript)s, 'Unknown term')",
            seed,
        )


def test_migration_leaves_kg_and_0034_columns_unchanged(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        # 0036 to 0039 are applied on top of 0035: revert them first.
        assert rollback(conn) == SCAN_BLOCK_WORD_VERSION
        assert rollback(conn) == PLANNING_BUDGET_VERSION
        assert rollback(conn) == MATCHING_VERSION
        assert rollback(conn) == NEXT_VERSION
        assert rollback(conn) == VERSION
    before = _kg_and_0034_columns(db)

    with db.connect() as conn:
        assert migrate(conn) == [
            VERSION,
            NEXT_VERSION,
            MATCHING_VERSION,
            PLANNING_BUDGET_VERSION,
            SCAN_BLOCK_WORD_VERSION,
        ]

    assert _kg_and_0034_columns(db) == before


def test_rollback_drops_study_goal_tables_and_reapply_restores_them(db: ScratchDatabase) -> None:
    tables = {
        "study_goals",
        "study_goal_concepts",
        "study_cold_tests",
        "study_transcripts",
        "study_offers",
    }
    assert _study_0035_tables(db) == tables
    columns_before = _study_0035_columns(db)

    with db.connect() as conn:
        # 0036 to 0039 are applied on top of 0035: revert them first.
        assert rollback(conn) == SCAN_BLOCK_WORD_VERSION
        assert rollback(conn) == PLANNING_BUDGET_VERSION
        assert rollback(conn) == MATCHING_VERSION
        assert rollback(conn) == NEXT_VERSION
        assert rollback(conn) == VERSION

    assert _study_0035_tables(db) == set()
    applied = _applied_versions(db)
    assert VERSION not in applied
    assert PREVIOUS_VERSION in applied

    with db.connect() as conn:
        assert migrate(conn) == [
            VERSION,
            NEXT_VERSION,
            MATCHING_VERSION,
            PLANNING_BUDGET_VERSION,
            SCAN_BLOCK_WORD_VERSION,
        ]

    assert _study_0035_tables(db) == tables
    assert _study_0035_columns(db) == columns_before


def test_cold_test_refuses_unknown_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        with pytest.raises(psycopg.errors.ForeignKeyViolation):
            with conn.transaction():
                conn.execute(
                    "INSERT INTO study_cold_tests (user_id, concept_id, due_on, outcome) "
                    "VALUES (%(user)s, 999999, '2026-01-01', 'pass')",
                    seed,
                )


def test_offer_refuses_unknown_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        with pytest.raises(psycopg.errors.ForeignKeyViolation):
            with conn.transaction():
                conn.execute(
                    "INSERT INTO study_offers (user_id, transcript_id, concept_id, concept_name) "
                    "VALUES (%(user)s, %(transcript)s, 999999, 'Cell')",
                    seed,
                )


def test_deleting_goal_removes_its_goal_concepts(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        goal = conn.execute(
            "INSERT INTO study_goals (user_id, text) VALUES (%(user)s, 'Pass biology') RETURNING id",
            seed,
        ).fetchone()
        assert goal is not None
        conn.execute(
            "INSERT INTO study_goal_concepts (goal_id, concept_id) VALUES (%s, %s)",
            (goal[0], seed["concept"]),
        )
        conn.execute("DELETE FROM study_goals WHERE id = %s", (goal[0],))
        remaining = conn.execute(
            "SELECT count(*) FROM study_goal_concepts WHERE goal_id = %s", (goal[0],)
        ).fetchone()
    assert remaining == (0,)
