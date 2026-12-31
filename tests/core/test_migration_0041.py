"""Migration 0041 switches the kg_ identity tables to the one concept store, against a real Postgres.

The database starts at 0040 with learning rows and settings rows seeded; 0041 is applied from the
real migrations dir, then rolled back and reapplied.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.storage.provision import MIGRATIONS_TABLE, migrate, rollback
from support.scratch_db import (
    ScratchDatabase,
    close_scratch_database,
    migrations_dir_through,
    open_scratch_database_at,
)

PREVIOUS_VERSION = "0040_quiz_question_owner"
VERSION = "0041_one_concept_store"

# Tables 0041 empties, and the tables it keeps with their rows.
EMPTIED = {
    "categories",
    "concept_aliases",
    "concept_choices",
    "concept_ignored",
    "concept_list",
    "concept_list_item",
    "concept_marks",
    "concept_mastery",
    "concept_merges",
    "concept_merge_rejected",
    "concept_views",
    "concepts",
    "course",
    "course_file",
    "course_item_map",
    "decision_point",
    "exam_mode_proposal_decision",
    "exam_mode_session",
    "exam_mode_signal",
    "exam_result",
    "exam_result_concept",
    "journal_entry",
    "jobs",
    "kg_contexts",
    "kg_concept_vectors",
    "kg_edges",
    "kg_match_questions",
    "kg_mentions",
    "kg_point_sources",
    "kg_points",
    "kg_sources",
    "kg_versions",
    "marks",
    "page_classifications",
    "scan_block_concepts",
    "study_attempts",
    "study_cold_tests",
    "study_conversations",
    "study_goal_concepts",
    "study_goals",
    "study_known",
    "study_known_history",
    "study_misconceptions",
    "study_offers",
    "study_point_state",
    "study_question_cache",
    "study_quiz_items",
    "study_quizzes",
    "study_reports",
    "study_transcripts",
    "study_turns",
    "syllabus",
    "syllabus_module",
    "syllabus_module_concept",
    "topic_aliases",
    "topics",
    "track",
    "track_goal",
    "track_goal_source",
    "track_item",
    "track_goal_concept",
    "trainer_evidence",
    "trainer_progress",
    "trainer_progress_doc",
}
KEPT = {
    "event",
    "joke_cache",
    "message",
    "page_summary",
    "quiz_allowed_source",
    "quiz_question",
    "quiz_source",
    "reader_document",
    "retrieval_entries",
    "study_profile",
    "usage_addon_daily",
    "usage_daily",
    "users",
}
DROPPED = {"kg_aliases", "kg_concept_topics", "kg_concepts", "kg_merges", "kg_topics"}


@pytest.fixture
def db(cfg: Config) -> Iterator[ScratchDatabase]:
    """A scratch database migrated up to 0040 only; 0041 is applied by the tests from a dir ending at 0041.

    Later migrations (0042 onwards) are left out of the dir, so migrate applies 0041 and nothing after it.
    """
    database = open_scratch_database_at(cfg, PREVIOUS_VERSION)
    scratch = migrations_dir_through(VERSION)
    database.migrations_dir = Path(scratch.name)
    yield database
    close_scratch_database(database)
    scratch.cleanup()


def _tables(conn: psycopg.Connection[Any]) -> set[str]:
    rows = conn.execute(
        "SELECT table_name FROM information_schema.tables "
        "WHERE table_schema = 'public' AND table_name <> %s",
        (MIGRATIONS_TABLE,),
    ).fetchall()
    return {row[0] for row in rows}


def _columns(conn: psycopg.Connection[Any], table: str) -> set[str]:
    rows = conn.execute(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_schema = 'public' AND table_name = %s",
        (table,),
    ).fetchall()
    return {row[0] for row in rows}


def _row_counts(conn: psycopg.Connection[Any], tables: set[str]) -> dict[str, int]:
    return {
        table: int(conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0]) for table in tables
    }


def _rows(conn: psycopg.Connection[Any], tables: set[str]) -> dict[str, list[str]]:
    """Return every row of each table as JSON text, all columns, in a stable order."""
    return {
        table: [
            row[0]
            for row in conn.execute(
                f"SELECT to_jsonb(t)::text FROM {table} t ORDER BY 1"
            ).fetchall()
        ]
        for table in tables
    }


def _seed_learning(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Insert one learning row per area of the old store and return some ids."""
    user = conn.execute(
        "INSERT INTO users (name) VALUES ('migration-user') RETURNING id"
    ).fetchone()
    assert user is not None
    user_id = int(user[0])
    category = conn.execute(
        "INSERT INTO categories (name) VALUES ('Biology') RETURNING id"
    ).fetchone()
    topic = conn.execute(
        "INSERT INTO topics (category_id, label) VALUES (%s, 'Cells') RETURNING id", (category[0],)
    ).fetchone()
    concept = conn.execute(
        "INSERT INTO concepts (topic_id, label) VALUES (%s, 'Cell') RETURNING id", (topic[0],)
    ).fetchone()
    other = conn.execute(
        "INSERT INTO concepts (topic_id, label) VALUES (%s, 'Cyte') RETURNING id", (topic[0],)
    ).fetchone()
    assert category is not None and topic is not None and concept is not None and other is not None
    conn.execute(
        "INSERT INTO concept_marks (user_id, concept_id, state) VALUES (%s, %s, 'known')",
        (user_id, concept[0]),
    )
    conn.execute(
        "INSERT INTO concept_merges (user_id, canonical_id, merged_id, score) VALUES (%s, %s, %s, 0.9)",
        (user_id, concept[0], other[0]),
    )
    conn.execute(
        "INSERT INTO marks (user_id, topic_id, status) VALUES (%s, %s, 'known')",
        (user_id, topic[0]),
    )
    conn.execute(
        "INSERT INTO journal_entry (user_id, kind, created_at) VALUES (%s, 'note', now())",
        (user_id,),
    )
    kg_topic = conn.execute(
        "INSERT INTO kg_topics (name, norm_name) VALUES ('Bio', 'bio') RETURNING id"
    ).fetchone()
    kg_concept = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Organ', 'organ') RETURNING id"
    ).fetchone()
    kg_other = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Tissue', 'tissue') RETURNING id"
    ).fetchone()
    assert kg_topic is not None and kg_concept is not None and kg_other is not None
    conn.execute(
        "INSERT INTO kg_concept_topics (concept_id, topic_id) VALUES (%s, %s)",
        (kg_concept[0], kg_topic[0]),
    )
    conn.execute(
        "INSERT INTO kg_aliases (concept_id, alias, norm_alias) VALUES (%s, 'Organelle', 'organelle')",
        (kg_concept[0],),
    )
    conn.execute(
        "INSERT INTO kg_merges (entity, canonical_id, merged_id) VALUES ('concept', %s, %s)",
        (kg_concept[0], kg_other[0]),
    )
    source = conn.execute(
        "INSERT INTO kg_sources (user_id, page_key, url) VALUES (%s, 'p1', 'https://x.test') RETURNING id",
        (user_id,),
    ).fetchone()
    point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, 'q', 'a', 'core', 'recall', 'k1') RETURNING id",
        (kg_concept[0],),
    ).fetchone()
    assert source is not None and point is not None
    conn.execute(
        "INSERT INTO study_known (user_id, concept_id) VALUES (%s, %s)", (user_id, kg_concept[0])
    )
    return {
        "user": user_id,
        "concept": int(concept[0]),
        "kg_concept": int(kg_concept[0]),
        "kg_point": int(point[0]),
    }


def _seed_kept(conn: psycopg.Connection[Any], user_id: int) -> None:
    """Insert one settings row into each kept table."""
    conn.execute("INSERT INTO study_profile (user_id) VALUES (%s)", (user_id,))
    conn.execute(
        "INSERT INTO usage_daily (user_id, day, micro_usd, calls) VALUES (%s, '2026-01-01', 10, 1)",
        (user_id,),
    )
    conn.execute(
        "INSERT INTO usage_addon_daily (user_id, day, model, input_tokens, output_tokens, "
        "cache_creation_input_tokens, cache_read_input_tokens, calls) "
        "VALUES (%s, '2026-01-01', 'm', 1, 1, 0, 0, 1)",
        (user_id,),
    )
    conn.execute("INSERT INTO quiz_source (url, tier, licence) VALUES ('https://q.test', 1, 'cc')")
    source = conn.execute("SELECT id FROM quiz_source").fetchone()
    assert source is not None
    conn.execute(
        "INSERT INTO quiz_question (source_id, question, choices, answer_index, owner_user_id) "
        "VALUES (%s, 'q?', '[\"a\",\"b\"]'::jsonb, 0, %s)",
        (source[0], user_id),
    )
    conn.execute(
        "INSERT INTO quiz_allowed_source (user_id, host, tier, status) VALUES (%s, 'q.test', 1, 'trusted')",
        (user_id,),
    )
    conn.execute(
        "INSERT INTO page_summary (url, text_sha256, summary) VALUES ('https://p.test', 'abc', 's')"
    )
    conn.execute(
        "INSERT INTO reader_document (user_id, media_type, size_bytes, sha256) VALUES (%s, 'application/pdf', 3, 'def')",
        (user_id,),
    )
    conn.execute(
        "INSERT INTO retrieval_entries (owner_user_id, source_ref, body) VALUES (%s, 'ref', 'body')",
        (user_id,),
    )
    conn.execute("INSERT INTO joke_cache (source_id, text) VALUES ('s', 'joke')")
    conn.execute(
        "INSERT INTO event (user_id, event_id, type, occurred_at, received_at) "
        "VALUES (%s, 'e1', 'open', now(), now())",
        (user_id,),
    )
    conn.execute(
        "INSERT INTO message (user_id, kind, created_at) VALUES (%s, 'notice', now())", (user_id,)
    )


def _apply_0041(conn: psycopg.Connection[Any], db: ScratchDatabase) -> None:
    applied = migrate(conn, db.migrations_dir)
    assert applied == [VERSION]


def test_0041_empties_learning_tables_and_keeps_settings_rows(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_learning(conn)
        _seed_kept(conn, ids["user"])
        kept_before = _rows(conn, KEPT)
        _apply_0041(conn, db)
        emptied_counts = _row_counts(conn, EMPTIED)
        kept_after = _rows(conn, KEPT)
    assert set(emptied_counts.values()) == {0}
    assert all(kept_before.values()), "every kept table needs a seeded row"
    assert kept_after == kept_before


def test_0041_table_lists_cover_the_live_table_set(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _apply_0041(conn, db)
        live = _tables(conn)
    assert DROPPED.isdisjoint(live)
    assert live == EMPTIED | KEPT


def test_0041_drops_kg_identity_tables_and_adds_new_columns(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _apply_0041(conn, db)
        assert {"trust"} <= _columns(conn, "concepts")
        assert {"quote", "model", "prompt_version"} <= _columns(conn, "concept_merges")
        category = conn.execute(
            "INSERT INTO categories (name) VALUES ('C') RETURNING id"
        ).fetchone()
        topic = conn.execute(
            "INSERT INTO topics (category_id, label) VALUES (%s, 'T') RETURNING id",
            (category[0],),
        ).fetchone()
        assert category is not None and topic is not None
        row = conn.execute(
            "INSERT INTO concepts (topic_id, label) VALUES (%s, 'New') RETURNING trust",
            (topic[0],),
        ).fetchone()
        assert row is not None and row[0] == "provisional"


def test_0041_repoints_kept_concept_and_topic_keys(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _apply_0041(conn, db)
        rows = conn.execute(
            "SELECT conrelid::regclass::text, confrelid::regclass::text FROM pg_constraint "
            "WHERE contype = 'f' AND conrelid IN ('kg_points'::regclass, 'kg_contexts'::regclass, "
            "'kg_edges'::regclass, 'kg_concept_vectors'::regclass, 'kg_match_questions'::regclass, "
            "'study_attempts'::regclass, 'study_known'::regclass, 'study_known_history'::regclass, "
            "'study_misconceptions'::regclass, 'study_goal_concepts'::regclass, "
            "'study_cold_tests'::regclass, 'study_offers'::regclass, 'kg_mentions'::regclass)"
        ).fetchall()
        referenced = {
            ref for _table, ref in rows if ref in ("concepts", "topics", "kg_concepts", "kg_topics")
        }
        assert referenced == {"concepts", "topics"}


def test_0041_does_not_reset_id_sequences(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_learning(conn)
        old_concept = ids["concept"]
        old_point = ids["kg_point"]
        _apply_0041(conn, db)
        category = conn.execute(
            "INSERT INTO categories (name) VALUES ('New area') RETURNING id"
        ).fetchone()
        topic = conn.execute(
            "INSERT INTO topics (category_id, label) VALUES (%s, 'New topic') RETURNING id",
            (category[0],),
        ).fetchone()
        assert category is not None and topic is not None
        new_concept = conn.execute(
            "INSERT INTO concepts (topic_id, label) VALUES (%s, 'New concept') RETURNING id",
            (topic[0],),
        ).fetchone()
        new_point = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
            "VALUES (%s, 'q2', 'a2', 'core', 'recall', 'k2') RETURNING id",
            (new_concept[0],),
        ).fetchone()
        assert new_concept is not None and new_point is not None
    assert int(new_concept[0]) > old_concept
    assert int(new_point[0]) > old_point


def test_0041_rollback_restores_old_tables_and_keys_then_migrate_works(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed_learning(conn)
        _seed_kept(conn, ids["user"])
        _apply_0041(conn, db)
        assert rollback(conn, db.migrations_dir) == VERSION
        # Old identity tables are back, empty; the new columns are gone.
        assert _tables(conn) & DROPPED == DROPPED
        assert "trust" not in _columns(conn, "concepts")
        assert not {"quote", "model", "prompt_version"} & _columns(conn, "concept_merges")
        kg_counts = _row_counts(conn, DROPPED)
        assert set(kg_counts.values()) == {0}
        rows = conn.execute(
            "SELECT confrelid::regclass::text FROM pg_constraint WHERE contype = 'f' "
            "AND conrelid = 'kg_points'::regclass AND confrelid <> conrelid"
        ).fetchall()
        assert rows == [("kg_concepts",)]
        # Reapply works and empties again.
        _apply_0041(conn, db)
        assert DROPPED.isdisjoint(_tables(conn))
        assert set(_row_counts(conn, EMPTIED).values()) == {0}
