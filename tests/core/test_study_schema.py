"""Migration 0034 adds the study_ tables; checks run against a real Postgres."""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.storage.provision import MIGRATIONS_TABLE, migrate, rollback
from support.scratch_db import ScratchDatabase

VERSION = "0034_study_core"
PREVIOUS_VERSION = "0033_kata_graph"
NEWEST_VERSION = "0035_study_goals"
VECTORS_VERSION = "0036_concept_vectors"
MATCHING_VERSION = "0037_concept_matching"
PLANNING_BUDGET_VERSION = "0038_drop_planning_budget"
SCAN_BLOCK_WORD_VERSION = "0039_scan_block_word"
VECTORS_TABLE = "kg_concept_vectors"
MATCHING_TABLE = "kg_match_questions"
# Columns 0037 adds to tables that 0033 created: (table, column).
MATCHING_COLUMNS = {
    ("kg_aliases", "source_id"),
    ("kg_aliases", "kind"),
    ("kg_edges", "quote"),
    ("kg_edges", "model"),
    ("kg_edges", "prompt_version"),
    ("kg_edges", "status"),
    ("kg_merges", "quote"),
    ("kg_merges", "model"),
    ("kg_merges", "prompt_version"),
}

# Each case: an INSERT with %(value)s in the CHECK column, a value the CHECK refuses, and one it accepts.
# Named parameters: user, concept, other, point, attempt, quiz, conversation come from _seed.
ENUM_CASES = [
    pytest.param(
        "INSERT INTO study_known (user_id, concept_id, state) VALUES (%(user)s, %(concept)s, %(value)s)",
        "mastered",
        "learning",
        id="study_known.state",
    ),
    pytest.param(
        "INSERT INTO study_known (user_id, concept_id, confidence) "
        "VALUES (%(user)s, %(concept)s, %(value)s)",
        "sure",
        "confirmed",
        id="study_known.confidence",
    ),
    pytest.param(
        "INSERT INTO study_known (user_id, concept_id, basis) VALUES (%(user)s, %(concept)s, %(value)s)",
        "guess",
        "quiz",
        id="study_known.basis",
    ),
    pytest.param(
        "INSERT INTO study_known_history (user_id, concept_id, from_state, to_state, to_confidence) "
        "VALUES (%(user)s, %(concept)s, %(value)s, 'learning', 'provisional')",
        "mastered",
        "new",
        id="study_known_history.from_state",
    ),
    pytest.param(
        "INSERT INTO study_known_history (user_id, concept_id, to_state, to_confidence) "
        "VALUES (%(user)s, %(concept)s, %(value)s, 'provisional')",
        "mastered",
        "known",
        id="study_known_history.to_state",
    ),
    pytest.param(
        "INSERT INTO study_known_history (user_id, concept_id, from_confidence, to_state, to_confidence) "
        "VALUES (%(user)s, %(concept)s, %(value)s, 'learning', 'provisional')",
        "sure",
        "built",
        id="study_known_history.from_confidence",
    ),
    pytest.param(
        "INSERT INTO study_known_history (user_id, concept_id, to_state, to_confidence) "
        "VALUES (%(user)s, %(concept)s, 'learning', %(value)s)",
        "sure",
        "confirmed",
        id="study_known_history.to_confidence",
    ),
    pytest.param(
        "INSERT INTO study_attempts (user_id, point_id, mode, qtype, verdict, grader) "
        "VALUES (%(user)s, %(point)s, %(value)s, 'recall', 'correct', 'exact')",
        "lecture",
        "quiz",
        id="study_attempts.mode",
    ),
    pytest.param(
        "INSERT INTO study_attempts (user_id, point_id, mode, qtype, verdict, grader) "
        "VALUES (%(user)s, %(point)s, 'quiz', %(value)s, 'correct', 'exact')",
        "essay",
        "why",
        id="study_attempts.qtype",
    ),
    pytest.param(
        "INSERT INTO study_attempts (user_id, point_id, mode, qtype, verdict, grader) "
        "VALUES (%(user)s, %(point)s, 'quiz', 'recall', %(value)s, 'exact')",
        "maybe",
        "partial",
        id="study_attempts.verdict",
    ),
    pytest.param(
        "INSERT INTO study_attempts (user_id, point_id, mode, qtype, verdict, wrong_kind, grader) "
        "VALUES (%(user)s, %(point)s, 'quiz', 'recall', 'wrong', %(value)s, 'exact')",
        "guess",
        "missing",
        id="study_attempts.wrong_kind",
    ),
    pytest.param(
        "INSERT INTO study_attempts (user_id, point_id, mode, qtype, verdict, grader) "
        "VALUES (%(user)s, %(point)s, 'quiz', 'recall', 'correct', %(value)s)",
        "human",
        "model",
        id="study_attempts.grader",
    ),
    pytest.param(
        "INSERT INTO study_reports (user_id, entity, entity_id) VALUES (%(user)s, %(value)s, %(point)s)",
        "topic",
        "point",
        id="study_reports.entity",
    ),
    pytest.param(
        "INSERT INTO study_reports (user_id, entity, entity_id, status) "
        "VALUES (%(user)s, 'concept', %(concept)s, %(value)s)",
        "pending",
        "open",
        id="study_reports.status",
    ),
    pytest.param(
        "INSERT INTO study_reports (user_id, entity, entity_id, prior_trust) "
        "VALUES (%(user)s, 'concept', %(concept)s, %(value)s)",
        "certain",
        "solid",
        id="study_reports.prior_trust",
    ),
    pytest.param(
        "INSERT INTO study_question_cache (point_id, qtype, text) VALUES (%(point)s, %(value)s, 'Why?')",
        "essay",
        "why",
        id="study_question_cache.qtype",
    ),
    pytest.param(
        "INSERT INTO study_quiz_items (quiz_id, pos, point_id, qtype, question_text) "
        "VALUES (%(quiz)s, 1, %(point)s, %(value)s, 'q')",
        "essay",
        "apply",
        id="study_quiz_items.qtype",
    ),
    pytest.param(
        "INSERT INTO study_misconceptions "
        "(user_id, point_id, concept_id, wrong_kind, failed_qtype, retest_after) "
        "VALUES (%(user)s, %(point)s, %(concept)s, %(value)s, 'recall', now())",
        "missing",
        "confused_with",
        id="study_misconceptions.wrong_kind",
    ),
    pytest.param(
        "INSERT INTO study_misconceptions "
        "(user_id, point_id, concept_id, wrong_kind, failed_qtype, retest_after) "
        "VALUES (%(user)s, %(point)s, %(concept)s, 'wrong_fact', %(value)s, now())",
        "essay",
        "why",
        id="study_misconceptions.failed_qtype",
    ),
    pytest.param(
        "INSERT INTO study_misconceptions "
        "(user_id, point_id, concept_id, wrong_kind, failed_qtype, retest_after, status) "
        "VALUES (%(user)s, %(point)s, %(concept)s, 'wrong_fact', 'recall', now(), %(value)s)",
        "closed",
        "fixed",
        id="study_misconceptions.status",
    ),
    pytest.param(
        "INSERT INTO study_conversations (user_id, mode) VALUES (%(user)s, %(value)s)",
        "chat",
        "assistant",
        id="study_conversations.mode",
    ),
    pytest.param(
        "INSERT INTO study_turns (conversation_id, role) VALUES (%(conversation)s, %(value)s)",
        "bot",
        "kata",
        id="study_turns.role",
    ),
]


def _seed(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Insert two concepts, a point, an attempt, a quiz and a conversation; return their ids by name."""
    concept = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Cell', 'cell') RETURNING id"
    ).fetchone()
    other = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Membrane', 'membrane') RETURNING id"
    ).fetchone()
    assert concept is not None and other is not None
    point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, 'q1', 'a', 'core', 'recall', 'k1') RETURNING id",
        (concept[0],),
    ).fetchone()
    assert point is not None
    attempt = conn.execute(
        "INSERT INTO study_attempts (user_id, point_id, mode, qtype, verdict, grader) "
        "VALUES (1, %s, 'quiz', 'recall', 'correct', 'exact') RETURNING id",
        (point[0],),
    ).fetchone()
    quiz = conn.execute("INSERT INTO study_quizzes (user_id) VALUES (1) RETURNING id").fetchone()
    conversation = conn.execute(
        "INSERT INTO study_conversations (user_id, mode) VALUES (1, 'assistant') RETURNING id"
    ).fetchone()
    assert attempt is not None and quiz is not None and conversation is not None
    return {
        "user": 1,
        "concept": int(concept[0]),
        "other": int(other[0]),
        "point": int(point[0]),
        "attempt": int(attempt[0]),
        "quiz": int(quiz[0]),
        "conversation": int(conversation[0]),
    }


def _study_tables(db: ScratchDatabase) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = 'public' AND starts_with(table_name, 'study_')"
        ).fetchall()
    return {row[0] for row in rows}


def _study_columns(db: ScratchDatabase) -> list[tuple[Any, ...]]:
    with db.connect() as conn:
        return conn.execute(
            "SELECT table_name, column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns "
            "WHERE table_schema = 'public' AND starts_with(table_name, 'study_') "
            "ORDER BY table_name, column_name"
        ).fetchall()


def _kg_columns(db: ScratchDatabase) -> list[tuple[Any, ...]]:
    with db.connect() as conn:
        return conn.execute(
            "SELECT table_name, column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns "
            "WHERE table_schema = 'public' AND starts_with(table_name, 'kg_') "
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


def test_attempt_refuses_row_with_neither_point_nor_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        with pytest.raises(psycopg.errors.CheckViolation):
            with conn.transaction():
                conn.execute(
                    "INSERT INTO study_attempts (user_id, mode, qtype, verdict, grader) "
                    "VALUES (1, 'quiz', 'recall', 'correct', 'exact')"
                )


@pytest.mark.parametrize(
    "sql_text",
    [
        pytest.param(
            "INSERT INTO study_attempts (user_id, point_id, mode, qtype, verdict, grader) "
            "VALUES (%(user)s, %(point)s, 'quiz', 'recall', 'correct', 'exact')",
            id="point_only",
        ),
        pytest.param(
            "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, verdict, grader) "
            "VALUES (%(user)s, %(concept)s, 'explain_back', 'explain', 'partial', 'model')",
            id="concept_only",
        ),
    ],
)
def test_attempt_accepts_row_with_point_or_concept(db: ScratchDatabase, sql_text: str) -> None:
    with db.connect() as conn:
        seed = _seed(conn)
        conn.execute(sql_text, seed)


def test_study_migration_leaves_kg_columns_unchanged(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        # 0035 to 0039 are applied on top of this study migration: revert them first.
        assert rollback(conn) == SCAN_BLOCK_WORD_VERSION
        assert rollback(conn) == PLANNING_BUDGET_VERSION
        assert rollback(conn) == MATCHING_VERSION
        assert rollback(conn) == VECTORS_VERSION
        assert rollback(conn) == NEWEST_VERSION
        assert rollback(conn) == VERSION
    kg_before_apply = _kg_columns(db)

    with db.connect() as conn:
        assert migrate(conn) == [
            VERSION,
            NEWEST_VERSION,
            VECTORS_VERSION,
            MATCHING_VERSION,
            PLANNING_BUDGET_VERSION,
            SCAN_BLOCK_WORD_VERSION,
        ]

    # 0036 and 0037 add kg tables and columns on purpose: compare every other kg_ column.
    kg_after_apply = [
        row
        for row in _kg_columns(db)
        if row[0] not in {VECTORS_TABLE, MATCHING_TABLE}
        and (row[0], row[1]) not in MATCHING_COLUMNS
    ]
    assert kg_after_apply == kg_before_apply


def test_rollback_drops_study_tables_and_reapply_restores_columns(db: ScratchDatabase) -> None:
    columns_before = _study_columns(db)
    assert _study_tables(db)

    with db.connect() as conn:
        # 0035 to 0039 are applied on top of this study migration: revert them first.
        assert rollback(conn) == SCAN_BLOCK_WORD_VERSION
        assert rollback(conn) == PLANNING_BUDGET_VERSION
        assert rollback(conn) == MATCHING_VERSION
        assert rollback(conn) == VECTORS_VERSION
        assert rollback(conn) == NEWEST_VERSION
        assert rollback(conn) == VERSION

    assert _study_tables(db) == set()
    applied = _applied_versions(db)
    assert VERSION not in applied
    assert PREVIOUS_VERSION in applied

    with db.connect() as conn:
        assert migrate(conn) == [
            VERSION,
            NEWEST_VERSION,
            VECTORS_VERSION,
            MATCHING_VERSION,
            PLANNING_BUDGET_VERSION,
            SCAN_BLOCK_WORD_VERSION,
        ]

    assert _study_tables(db)
    assert _study_columns(db) == columns_before
