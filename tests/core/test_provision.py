"""Provisioning, migration runner and schema 0001 against a real Postgres."""

from __future__ import annotations

import importlib.util
import uuid
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import psycopg
import pytest
from kata_core.config import Config, ConfigError
from kata_core.storage.provision import (
    MIGRATION_GLOB,
    MIGRATIONS_DIR,
    MIGRATIONS_TABLE,
    connect,
    create_database,
    drop_database,
    migrate,
)
from psycopg import sql
from support.scratch_db import CREATED_DB_NAMES, ScratchDatabase, pooled_database_name, template_name

ROOT = Path(__file__).resolve().parents[2]
SCHEMA_TABLES = {
    "users",
    "categories",
    "topics",
    "topic_aliases",
    "marks",
    "jobs",
    "concepts",
    "concept_aliases",
    "concept_merges",
    "concept_merge_rejected",
    "concept_ignored",
    "concept_views",
    "page_classifications",
    "concept_choices",
    "scan_block_concepts",
    "concept_list",
    "concept_list_item",
    "retrieval_entries",
    "usage_daily",
    "usage_addon_daily",
    "journal_entry",
    "event",
    "message",
    "course",
    "course_file",
    "course_item_map",
    "trainer_progress",
    "trainer_progress_doc",
    "trainer_evidence",
    "concept_mastery",
    "syllabus",
    "syllabus_module",
    "syllabus_module_concept",
    "track",
    "track_item",
    "decision_point",
    "track_goal",
    "track_goal_source",
    "track_goal_concept",
    "quiz_source",
    "quiz_question",
    "quiz_allowed_source",
    "exam_result",
    "exam_result_concept",
    "page_summary",
    "kg_concept_vectors",
    "kg_match_questions",
    "reader_document",
    "joke_cache",
    "exam_mode_session",
    "exam_mode_signal",
    "exam_mode_proposal_decision",
    "kg_sources",
    "kg_points",
    "kg_point_sources",
    "kg_contexts",
    "kg_mentions",
    "kg_edges",
    "kg_versions",
    "study_attempts",
    "study_known",
    "study_known_history",
    "concept_state",
    "study_lower_questions",
    "study_point_state",
    "study_profile",
    "study_reports",
    "study_question_cache",
    "study_quizzes",
    "study_quiz_items",
    "study_misconceptions",
    "study_conversations",
    "study_turns",
    "study_goals",
    "study_goal_concepts",
    "study_cold_tests",
    "study_transcripts",
    "study_offers",
    "course_lesson",
    "course_lesson_answer",
}


@pytest.fixture(scope="module", autouse=True)
def no_leftover_test_db(cfg: Config) -> Iterator[None]:
    """After this module, no test database it created may still exist."""
    start = len(CREATED_DB_NAMES)
    yield
    # The process-wide template and pooled database are dropped by the session fixtures, not by this module.
    kept = {template_name(), pooled_database_name()}
    created = [name for name in CREATED_DB_NAMES[start:] if name not in kept]
    with connect(cfg, autocommit=True) as conn:
        rows = conn.execute("SELECT datname FROM pg_database").fetchall()
    existing = {row[0] for row in rows}
    leftover = sorted(set(created) & existing)
    assert not leftover, f"test databases left behind: {leftover}"


def _applied_versions(conn: psycopg.Connection[Any]) -> list[str]:
    rows = conn.execute(
        sql.SQL("SELECT version FROM {} ORDER BY version").format(sql.Identifier(MIGRATIONS_TABLE))
    ).fetchall()
    return [row[0] for row in rows]


def test_connect_uses_configured_database(cfg: Config) -> None:
    with connect(cfg) as conn:
        assert conn.info.dbname == cfg.get("database", "name")
        assert conn.info.port == cfg.get("database", "port")


def test_connect_missing_password_env_raises(cfg: Config, monkeypatch: pytest.MonkeyPatch) -> None:
    env_name = cfg.get("database", "password_env")
    monkeypatch.delenv(env_name, raising=False)
    with pytest.raises(ConfigError, match=env_name):
        connect(cfg)


def test_create_and_drop_database(cfg: Config, request: pytest.FixtureRequest) -> None:
    name = f"{cfg.get('database', 'name')}_t{uuid.uuid4().hex[:8]}"
    request.addfinalizer(lambda: drop_database(cfg, name))
    create_database(cfg, name)
    assert _database_exists(cfg, name)
    drop_database(cfg, name)
    assert not _database_exists(cfg, name)


def _database_exists(cfg: Config, name: str) -> bool:
    with connect(cfg, autocommit=True) as conn:
        row = conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone()
    return row is not None


def test_migrate_twice_leaves_one_row_per_migration(db: ScratchDatabase) -> None:
    files = sorted(path.stem for path in MIGRATIONS_DIR.glob(MIGRATION_GLOB))
    assert files, "no migration files found"
    with db.connect() as conn:
        assert _applied_versions(conn) == files
        assert migrate(conn) == []
        assert _applied_versions(conn) == files


def test_every_schema_table_exists(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = 'public' AND table_name <> %s",
            (MIGRATIONS_TABLE,),
        ).fetchall()
    assert {row[0] for row in rows} == SCHEMA_TABLES


def test_bad_migration_rolls_back_and_records_nothing(db: ScratchDatabase, tmp_path: Path) -> None:
    (tmp_path / "0001_ok.sql").write_text("CREATE TABLE probe_ok (id int);", encoding="utf-8")
    (tmp_path / "0002_bad.sql").write_text(
        "CREATE TABLE probe_bad (id int); SELECT * FROM no_such_table;", encoding="utf-8"
    )
    with db.connect() as conn, pytest.raises(psycopg.errors.UndefinedTable):
        migrate(conn, tmp_path)
    with db.connect() as conn:
        versions = _applied_versions(conn)
        probe_tables = {
            row[0]
            for row in conn.execute(
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_schema = 'public' AND table_name LIKE 'probe_%'"
            ).fetchall()
        }
    assert "0002_bad" not in versions
    assert "0001_ok" in versions
    assert probe_tables == {"probe_ok"}


def test_no_default_literals_in_provision_module() -> None:
    source = (ROOT / "core" / "kata_core" / "storage" / "provision.py").read_text(encoding="utf-8")
    assert "127.0.0.1" not in source
    assert "5432" not in source
    assert "kata_dev" not in source


def _load_cli() -> ModuleType:
    spec = importlib.util.spec_from_file_location("kata_db", ROOT / "scripts" / "db" / "kata_db.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize(
    ("argv", "command"),
    [(["create", "x"], "create"), (["migrate"], "migrate"), (["drop", "x"], "drop")],
)
def test_cli_parses_subcommand(argv: list[str], command: str) -> None:
    cli = _load_cli()
    assert cli._parser().parse_args(argv).command == command
