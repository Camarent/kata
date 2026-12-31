"""Migration 0042 gives the one learning record its shape, against a real Postgres.

The database starts at 0041 with learning rows seeded; 0042 is applied from the real migrations
dir, then rolled back and reapplied.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.storage.provision import MIGRATIONS_DIR, migrate, rollback
from support.scratch_db import (
    ScratchDatabase,
    close_scratch_database,
    migrations_dir_through,
    open_scratch_database_at,
)

PREVIOUS_VERSION = "0041_one_concept_store"
VERSION = "0042_learning_record"


@pytest.fixture
def db(cfg: Config) -> Iterator[ScratchDatabase]:
    """A scratch database migrated up to 0041 only; 0042 is applied by the tests from a dir ending at 0042."""
    database = open_scratch_database_at(cfg, PREVIOUS_VERSION)
    scratch = migrations_dir_through(VERSION)
    database.migrations_dir = Path(scratch.name)
    yield database
    close_scratch_database(database)
    scratch.cleanup()


def _one(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()) -> int:
    row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


def _columns(conn: psycopg.Connection[Any], table: str) -> set[str]:
    rows = conn.execute(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_schema = 'public' AND table_name = %s",
        (table,),
    ).fetchall()
    return {row[0] for row in rows}


def _apply_0042(conn: psycopg.Connection[Any], db: ScratchDatabase) -> None:
    assert migrate(conn, db.migrations_dir) == [VERSION]


def _seed_base(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """One user and two concepts, each with a study_known row, an attempt and a history row, at 0041."""
    user = _one(conn, "INSERT INTO users (name) VALUES ('learner') RETURNING id")
    category = _one(conn, "INSERT INTO categories (name) VALUES ('Biology') RETURNING id")
    topic = _one(
        conn, "INSERT INTO topics (category_id, label) VALUES (%s, 'Cells') RETURNING id", (category,)
    )
    cell = _one(conn, "INSERT INTO concepts (topic_id, label) VALUES (%s, 'Cell') RETURNING id", (topic,))
    cyte = _one(conn, "INSERT INTO concepts (topic_id, label) VALUES (%s, 'Cyte') RETURNING id", (topic,))
    conn.execute(
        "INSERT INTO study_known (user_id, concept_id, state, confidence, basis, updated_at) "
        "VALUES (%s, %s, 'known', 'confirmed', 'user', '2026-01-02T10:00:00Z')",
        (user, cell),
    )
    conn.execute(
        "INSERT INTO study_known (user_id, concept_id, state, confidence, basis, updated_at) "
        "VALUES (%s, %s, 'learning', 'provisional', 'quiz', '2026-01-03T10:00:00Z')",
        (user, cyte),
    )
    attempt = _one(
        conn,
        "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, verdict, grader) "
        "VALUES (%s, %s, 'quiz', 'recall', 'correct', 'exact') RETURNING id",
        (user, cell),
    )
    conn.execute(
        "INSERT INTO study_known_history (user_id, concept_id, from_state, to_state, to_confidence, reason, attempt_id) "
        "VALUES (%s, %s, 'new', 'known', 'confirmed', 'quiz', %s)",
        (user, cell, attempt),
    )
    return {"user": user, "cell": cell, "cyte": cyte, "attempt": attempt}


def _history(
    conn: psycopg.Connection[Any], user: int, concept: int, attempt: int | None = None
) -> int:
    return _one(
        conn,
        "INSERT INTO study_known_history (user_id, concept_id, to_state, to_confidence, reason, attempt_id) "
        "VALUES (%s, %s, 'known', 'confirmed', 'quiz', %s) RETURNING id",
        (user, concept, attempt),
    )


def _lower_question(
    conn: psycopg.Connection[Any], user: int, concept: int, history: int, status: str = "open"
) -> int:
    return _one(
        conn,
        "INSERT INTO study_lower_questions (user_id, concept_id, history_id, status) "
        "VALUES (%s, %s, %s, %s) RETURNING id",
        (user, concept, history, status),
    )


def _count(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...]) -> int:
    return _one(conn, sql, params)


def test_c1_study_known_gains_source_evidence_and_created_at(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        rows = {
            row[0]: row[1:]
            for row in conn.execute(
                "SELECT concept_id, source, evidence, created_at = updated_at "
                "FROM study_known WHERE user_id = %s",
                (ids["user"],),
            ).fetchall()
        }
    assert rows[ids["cell"]] == ("user", "", True)
    assert rows[ids["cyte"]] == ("evidence", "", True)


@pytest.mark.parametrize("basis", ["course", "exam", "transcript"], ids=["course", "exam", "transcript"])
def test_c1_basis_check_takes_course_exam_and_transcript(db: ScratchDatabase, basis: str) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        conn.execute(
            "UPDATE study_known SET basis = %s WHERE user_id = %s AND concept_id = %s",
            (basis, ids["user"], ids["cyte"]),
        )
        row = conn.execute(
            "SELECT basis FROM study_known WHERE user_id = %s AND concept_id = %s",
            (ids["user"], ids["cyte"]),
        ).fetchone()
    assert row == (basis,)


def test_c2_history_takes_kind_from_reason_and_accepts_no_state_rows(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        kind = conn.execute(
            "SELECT kind FROM study_known_history WHERE user_id = %s", (ids["user"],)
        ).fetchone()
        conn.execute(
            "INSERT INTO study_known_history (user_id, concept_id, reason, kind, outcome, detail) "
            "VALUES (%s, %s, 'note', 'evidence', 'seen', 'page 3')",
            (ids["user"], ids["cyte"]),
        )
        no_state = conn.execute(
            "SELECT to_state, to_confidence, outcome, detail FROM study_known_history "
            "WHERE user_id = %s AND kind = 'evidence'",
            (ids["user"],),
        ).fetchone()
    assert kind == ("quiz",)
    assert no_state == (None, None, "seen", "page 3")


def test_c3_attempts_take_source_quiz_course_choice_and_course_item(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        for mode, qtype in (("source_quiz", "choice"), ("course", "course_item")):
            conn.execute(
                "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, verdict, grader) "
                "VALUES (%s, %s, %s, %s, 'correct', 'exact')",
                (ids["user"], ids["cell"], mode, qtype),
            )
        with pytest.raises(psycopg.errors.CheckViolation):
            with conn.transaction():
                conn.execute(
                    "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, verdict, grader) "
                    "VALUES (%s, %s, 'bogus', 'recall', 'correct', 'exact')",
                    (ids["user"], ids["cell"]),
                )


def test_c4_one_open_lower_question_per_user_and_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        history = _history(conn, ids["user"], ids["cell"])
        _lower_question(conn, ids["user"], ids["cell"], history)
        _lower_question(conn, ids["user"], ids["cell"], history, status="kept")
        with pytest.raises(psycopg.errors.UniqueViolation):
            with conn.transaction():
                _lower_question(conn, ids["user"], ids["cell"], history)


def test_c5_deleting_a_concept_removes_its_learning_rows(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        history = _history(conn, ids["user"], ids["cell"])
        _lower_question(conn, ids["user"], ids["cell"], history)
        conn.execute("DELETE FROM concepts WHERE id = %s", (ids["cell"],))
        remaining = {
            table: _count(
                conn, f"SELECT count(*) FROM {table} WHERE concept_id = %s", (ids["cell"],)
            )
            for table in ("study_known", "study_known_history", "study_lower_questions", "study_attempts")
        }
    assert remaining == {
        "study_known": 0,
        "study_known_history": 0,
        "study_lower_questions": 0,
        "study_attempts": 0,
    }


def test_c5_deleting_an_attempt_or_history_row_removes_rows_that_point_at_it(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        history = _history(conn, ids["user"], ids["cell"], ids["attempt"])
        _lower_question(conn, ids["user"], ids["cell"], history)
        other = _history(conn, ids["user"], ids["cyte"])
        _lower_question(conn, ids["user"], ids["cyte"], other)
        conn.execute("DELETE FROM study_attempts WHERE id = %s", (ids["attempt"],))
        after_attempt = _count(
            conn,
            "SELECT count(*) FROM study_known_history WHERE attempt_id = %s",
            (ids["attempt"],),
        )
        lower_for_cell = _count(
            conn,
            "SELECT count(*) FROM study_lower_questions WHERE concept_id = %s",
            (ids["cell"],),
        )
        conn.execute("DELETE FROM study_known_history WHERE id = %s", (other,))
        lower_for_cyte = _count(
            conn,
            "SELECT count(*) FROM study_lower_questions WHERE history_id = %s",
            (other,),
        )
    assert after_attempt == 0
    assert lower_for_cell == 0
    assert lower_for_cyte == 0


def test_c6_merged_concept_shows_the_state_of_its_canonical_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        conn.execute(
            "INSERT INTO concept_merges (user_id, canonical_id, merged_id, score) VALUES (%s, %s, %s, 0.9)",
            (ids["user"], ids["cell"], ids["cyte"]),
        )
        rows = conn.execute(
            "SELECT concept_id, live_id, state FROM concept_state WHERE user_id = %s ORDER BY concept_id",
            (ids["user"],),
        ).fetchall()
    assert rows == [(ids["cell"], ids["cell"], "known"), (ids["cyte"], ids["cell"], "known")]


def test_c6_canonical_user_row_wins_over_a_stronger_merged_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        conn.execute(
            "UPDATE study_known SET state = 'learning', source = 'user' WHERE user_id = %s AND concept_id = %s",
            (ids["user"], ids["cell"]),
        )
        conn.execute(
            "UPDATE study_known SET state = 'known', source = 'evidence' WHERE user_id = %s AND concept_id = %s",
            (ids["user"], ids["cyte"]),
        )
        conn.execute(
            "INSERT INTO concept_merges (user_id, canonical_id, merged_id, score) VALUES (%s, %s, %s, 0.9)",
            (ids["user"], ids["cell"], ids["cyte"]),
        )
        state = conn.execute(
            "SELECT state FROM concept_state WHERE user_id = %s AND concept_id = %s",
            (ids["user"], ids["cyte"]),
        ).fetchone()
    assert state == ("learning",)


def test_c6_after_undo_each_concept_shows_its_own_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        conn.execute(
            "INSERT INTO concept_merges (user_id, canonical_id, merged_id, score, undone_at) "
            "VALUES (%s, %s, %s, 0.9, now())",
            (ids["user"], ids["cell"], ids["cyte"]),
        )
        rows = conn.execute(
            "SELECT concept_id, live_id, state FROM concept_state WHERE user_id = %s ORDER BY concept_id",
            (ids["user"],),
        ).fetchall()
    assert rows == [(ids["cell"], ids["cell"], "known"), (ids["cyte"], ids["cyte"], "learning")]


def _plan_nodes(node: dict[str, Any]) -> list[dict[str, Any]]:
    nodes = [node]
    for child in node.get("Plans", []):
        nodes.extend(_plan_nodes(child))
    return nodes


def test_c8_one_user_one_concept_read_plans_no_cte_scan_and_filters_study_known_by_user(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        other = _one(conn, "INSERT INTO users (name) VALUES ('other') RETURNING id")
        conn.execute(
            "INSERT INTO study_known (user_id, concept_id, state, confidence, basis, updated_at) "
            "VALUES (%s, %s, 'learning', 'provisional', 'quiz', '2026-01-03T10:00:00Z')",
            (other, ids["cell"]),
        )
        _apply_0042(conn, db)
        plan = conn.execute(
            "EXPLAIN (FORMAT JSON) SELECT state FROM concept_state WHERE user_id = %s AND concept_id = %s",
            (ids["user"], ids["cell"]),
        ).fetchone()
    assert plan is not None
    nodes = _plan_nodes(plan[0][0]["Plan"])
    # Each CTE of the view is inlined, so the read never builds one whole for every user.
    assert [node for node in nodes if node["Node Type"] == "CTE Scan"] == []
    study_known_scans = [node for node in nodes if node.get("Relation Name") == "study_known"]
    assert study_known_scans
    for node in study_known_scans:
        conditions = " ".join(str(node.get(key, "")) for key in ("Filter", "Index Cond", "Recheck Cond"))
        assert "user_id" in conditions


def test_c7_down_restores_the_0041_shape_and_up_again_works_with_rows(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed_base(conn)
        _apply_0042(conn, db)
        conn.execute(
            "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, verdict, grader) "
            "VALUES (%s, %s, 'course', 'course_item', 'correct', 'exact')",
            (ids["user"], ids["cell"]),
        )
        conn.execute(
            "UPDATE study_known SET basis = 'exam' WHERE user_id = %s AND concept_id = %s",
            (ids["user"], ids["cyte"]),
        )
        assert rollback(conn, MIGRATIONS_DIR) == VERSION
        assert {"source", "evidence", "created_at"}.isdisjoint(_columns(conn, "study_known"))
        assert {"kind", "outcome", "detail"}.isdisjoint(_columns(conn, "study_known_history"))
        assert conn.execute("SELECT to_regclass('study_lower_questions')").fetchone() == (None,)
        assert conn.execute("SELECT to_regclass('concept_state')").fetchone() == (None,)
        kept = _count(
            conn, "SELECT count(*) FROM study_known WHERE user_id = %s AND concept_id = %s",
            (ids["user"], ids["cell"]),
        )
        evidence = _count(
            conn,
            "SELECT count(*) FROM study_attempts WHERE mode = 'course' OR qtype = 'course_item'",
            (),
        )
        exam = _count(conn, "SELECT count(*) FROM study_known WHERE basis = 'exam'", ())
        assert (kept, evidence, exam) == (1, 0, 0)
        _apply_0042(conn, db)
        # The cyte row was an exam row, so the down deleted it: only the cell row shows again.
        assert _count(conn, "SELECT count(*) FROM concept_state WHERE user_id = %s", (ids["user"],)) == 1
