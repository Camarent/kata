"""Migration 0043 carries concept marks and past evidence into the learning record, then drops concept_marks.

The database starts at 0042 with learning rows seeded; 0043 is applied from the real migrations dir,
then rolled back and reapplied.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.storage.learning_record import KINDS, OUTCOMES
from kata_core.storage.provision import MIGRATIONS_TABLE, migrate, rollback
from support.scratch_db import (
    ScratchDatabase,
    close_scratch_database,
    migrations_dir_through,
    open_scratch_database_at,
)

PREVIOUS_VERSION = "0042_learning_record"
VERSION = "0043_merge_concept_marks"

T0 = "2026-01-01 08:00:00+00"
T1 = "2026-02-01 09:00:00+00"
T2 = "2026-03-01 10:00:00+00"
# Tables 0043 keeps: their rows must stay exactly as they were.
KEPT_TABLES = (
    "study_attempts",
    "trainer_evidence",
    "exam_result_concept",
    "concept_mastery",
    "marks",
)
# Every attempt mode 0042 allows, and every old history reason 0043 maps, with or without an attempt.
ATTEMPT_MODES = (
    "quiz",
    "explain_back",
    "calibration",
    "daily",
    "cold_test",
    "build",
    "transcript",
    "source_quiz",
    "course",
)
REASONS_WITHOUT_ATTEMPT = (
    "project_check",
    "transcript_offer",
    "failed_answer",
    "cold_test",
    "quiz",
    "mark",
    "nonsense",
    "calibration",
)
# (reason, kind, outcome) after 0043 for a history row without an attempt, by reason.
EXPECTED_WITHOUT_ATTEMPT = (
    ("project_check", "project", "set"),
    ("transcript_offer", "transcript", "correct"),
    ("failed_answer", "study_quiz", "wrong"),
    ("cold_test", "cold_test", "wrong"),
    ("quiz", "mark", "set"),
    ("mark", "mark", "set"),
    ("nonsense", "mark", "set"),
    ("calibration", "calibration", "correct"),
)
# (reason, kind, outcome) after 0043 for a history row with an attempt: the mode's kind, the verdict.
# The last row is the cold_test attempt that _seed names in a history row; that row has no reason.
EXPECTED_WITH_ATTEMPT = (
    ("quiz", "study_quiz", "partial"),
    ("explain_back", "explain_back", "partial"),
    ("calibration", "calibration", "partial"),
    ("daily", "study_quiz", "partial"),
    ("cold_test", "cold_test", "partial"),
    ("build", "project", "partial"),
    ("transcript", "transcript", "partial"),
    ("source_quiz", "source_quiz", "partial"),
    ("course", "course", "partial"),
    ("", "cold_test", "partial"),
)


@pytest.fixture
def db(cfg: Config) -> Iterator[ScratchDatabase]:
    """A scratch database migrated up to 0042; 0043 is applied by the tests from a dir ending at 0043."""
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


def _one(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()) -> int:
    row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


def _count(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()) -> int:
    row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


def _rows(conn: psycopg.Connection[Any], table: str) -> list[str]:
    """Every row of a table as JSON text, all columns, in a stable order."""
    return [
        row[0]
        for row in conn.execute(f"SELECT to_jsonb(t)::text FROM {table} t ORDER BY 1").fetchall()
    ]


def _history(conn: psycopg.Connection[Any]) -> list[str]:
    """Every history row as JSON text without its id, so a rebuilt row compares equal."""
    return [
        row[0]
        for row in conn.execute(
            "SELECT (to_jsonb(t) - 'id')::text FROM study_known_history t ORDER BY 1"
        ).fetchall()
    ]


def _seed(conn: psycopg.Connection[Any], *, full: bool = True) -> dict[str, int]:
    """Seed marks, study rows and evidence at 0042.

    full=True adds two marks that lose to a study_known row (Organ, Gland). full=False leaves those
    two without a study_known row, so every mark wins or is copied and the down script can rebuild them.
    """
    user_row = conn.execute("INSERT INTO users (name) VALUES ('alice') RETURNING id").fetchone()
    category = conn.execute(
        "INSERT INTO categories (name) VALUES ('Biology') RETURNING id"
    ).fetchone()
    assert user_row is not None and category is not None
    user = int(user_row[0])
    topic = conn.execute(
        "INSERT INTO topics (category_id, label) VALUES (%s, 'Cells') RETURNING id", (category[0],)
    ).fetchone()
    assert topic is not None
    ids: dict[str, int] = {"user": user}
    for label in ("Cell", "Cyte", "Organ", "Tissue", "Nerve", "Gland"):
        row = conn.execute(
            "INSERT INTO concepts (topic_id, label) VALUES (%s, %s) RETURNING id", (topic[0], label)
        ).fetchone()
        assert row is not None
        ids[label] = int(row[0])

    # Cyte is merged into Cell: its mark is still carried under Cyte's own id.
    conn.execute(
        "INSERT INTO concept_merges (user_id, canonical_id, merged_id, score) VALUES (%s, %s, %s, 0.9)",
        (user, ids["Cell"], ids["Cyte"]),
    )

    marks = [
        ("Cell", "known", "user", "cell note", T0, T1),
        ("Cyte", "learning", "trainer", "from course", T0, T1),
        ("Tissue", "known", "user", "mine", T0, T2),
        ("Nerve", "learning", "user", "nerve note", T0, T1),
        ("Organ", "learning", "user", "organ note", T0, T2),
        ("Gland", "learning", "trainer", "gland", T0, T2),
    ]
    for label, state, source, evidence, created, updated in marks:
        conn.execute(
            "INSERT INTO concept_marks (user_id, concept_id, state, evidence, created_at, updated_at, source) "
            "VALUES (%s, %s, %s, %s, %s::timestamptz, %s::timestamptz, %s)",
            (user, ids[label], state, evidence, created, updated, source),
        )

    studies = [
        ("Tissue", "learning", "evidence", "quiz", "confirmed", T1),
        ("Nerve", "learning", "evidence", "quiz", "provisional", T1),
    ]
    if full:
        studies += [
            ("Organ", "known", "evidence", "quiz", "confirmed", T1),
            ("Gland", "known", "user", "user", "confirmed", T1),
        ]
    for label, state, source, basis, confidence, updated in studies:
        conn.execute(
            "INSERT INTO study_known (user_id, concept_id, state, confidence, basis, updated_at, source, created_at) "
            "VALUES (%s, %s, %s, %s, %s, %s::timestamptz, %s, %s::timestamptz)",
            (user, ids[label], state, confidence, basis, updated, source, T0),
        )

    point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, 'q', 'a', 'core', 'recall', 'k1') RETURNING id",
        (ids["Organ"],),
    ).fetchone()
    assert point is not None
    ids["point"] = int(point[0])

    # Attempts: on a concept, on a point of a concept, one that a history row already names, and a source quiz.
    conn.execute(
        "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, verdict, grader, created_at) "
        "VALUES (%s, %s, 'quiz', 'recall', 'correct', 'exact', %s::timestamptz)",
        (user, ids["Organ"], T1),
    )
    conn.execute(
        "INSERT INTO study_attempts (user_id, point_id, mode, qtype, verdict, grader, created_at) "
        "VALUES (%s, %s, 'explain_back', 'why', 'wrong', 'model', %s::timestamptz)",
        (user, ids["point"], T1),
    )
    named = conn.execute(
        "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, verdict, grader, created_at) "
        "VALUES (%s, %s, 'cold_test', 'apply', 'partial', 'check', %s::timestamptz) RETURNING id",
        (user, ids["Tissue"], T1),
    ).fetchone()
    assert named is not None
    conn.execute(
        "INSERT INTO study_known_history (user_id, concept_id, to_state, to_confidence, kind, attempt_id, at) "
        "VALUES (%s, %s, 'learning', 'provisional', 'cold_test', %s, %s::timestamptz)",
        (user, ids["Tissue"], named[0], T1),
    )
    conn.execute(
        "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, verdict, grader, created_at) "
        "VALUES (%s, %s, 'source_quiz', 'choice', 'correct', 'exact', %s::timestamptz)",
        (user, ids["Nerve"], T1),
    )

    # Trainer evidence: two rows on item i1 of a live course, one row of a course that is then deleted.
    course = conn.execute(
        "INSERT INTO course (user_id, title, status) VALUES (%s, 'Biology', 'queued') RETURNING id",
        (user,),
    ).fetchone()
    gone = conn.execute(
        "INSERT INTO course (user_id, title, status) VALUES (%s, 'Gone', 'queued') RETURNING id",
        (user,),
    ).fetchone()
    assert course is not None and gone is not None
    conn.execute(
        "INSERT INTO course_item_map (course_id, item_id, concept_id) VALUES (%s, 'i1', %s)",
        (course[0], ids["Gland"]),
    )
    conn.execute(
        "INSERT INTO course_item_map (course_id, item_id, concept_id) VALUES (%s, 'g1', %s)",
        (gone[0], ids["Nerve"]),
    )
    conn.execute(
        "INSERT INTO trainer_evidence (user_id, course_id, item_id, ok, bad, created_at) "
        "VALUES (%s, %s, 'i1', 2, 0, %s::timestamptz)",
        (user, course[0], T1),
    )
    conn.execute(
        "INSERT INTO trainer_evidence (user_id, course_id, item_id, ok, bad, created_at) "
        "VALUES (%s, %s, 'i1', 0, 1, %s::timestamptz)",
        (user, course[0], T2),
    )
    conn.execute(
        "INSERT INTO trainer_evidence (user_id, course_id, item_id, ok, bad, created_at) "
        "VALUES (%s, %s, 'g1', 1, 0, %s::timestamptz)",
        (user, gone[0], T1),
    )
    conn.execute("DELETE FROM course WHERE id = %s", (gone[0],))

    # Exam: one confirmed concept answer and one unconfirmed.
    result = conn.execute(
        "INSERT INTO exam_result (user_id, origin, taken_at, status) "
        "VALUES (%s, 'dojo', %s::timestamptz, 'confirmed') RETURNING id",
        (user, T2),
    ).fetchone()
    assert result is not None
    conn.execute(
        "INSERT INTO exam_result_concept (result_id, concept_id, correct, confirmed) VALUES (%s, %s, true, true)",
        (result[0], ids["Gland"]),
    )
    conn.execute(
        "INSERT INTO exam_result_concept (result_id, concept_id, correct, confirmed) VALUES (%s, %s, false, false)",
        (result[0], ids["Organ"]),
    )

    conn.execute(
        "INSERT INTO concept_mastery (user_id, concept_id, score) VALUES (%s, %s, 0.5)",
        (user, ids["Cell"]),
    )
    conn.execute(
        "INSERT INTO marks (user_id, topic_id, status) VALUES (%s, %s, 'known')", (user, topic[0])
    )
    return ids


def _apply_0043(conn: psycopg.Connection[Any], db: ScratchDatabase) -> None:
    applied = migrate(conn, db.migrations_dir)
    assert applied == [VERSION]


def test_c1_mark_without_known_row_is_copied_under_same_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        _apply_0043(conn, db)
        cell = conn.execute(
            "SELECT state, confidence, basis, source, evidence, created_at = %s::timestamptz, "
            "updated_at = %s::timestamptz FROM study_known WHERE user_id = %s AND concept_id = %s",
            (T0, T1, ids["user"], ids["Cell"]),
        ).fetchone()
        cyte = conn.execute(
            "SELECT state, basis, source, evidence, created_at = %s::timestamptz, "
            "updated_at = %s::timestamptz FROM study_known WHERE user_id = %s AND concept_id = %s",
            (T0, T1, ids["user"], ids["Cyte"]),
        ).fetchone()
    assert cell == ("known", "provisional", "user", "user", "cell note", True, True)
    assert cyte == ("learning", "course", "trainer", "from course", True, True)


def test_c2_known_is_never_lowered_and_source_follows_the_winner(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        _apply_0043(conn, db)
        rows = {
            label: conn.execute(
                "SELECT state, source, evidence, updated_at = %s::timestamptz FROM study_known "
                "WHERE user_id = %s AND concept_id = %s",
                (T2 if label == "Tissue" else T1, ids["user"], ids[label]),
            ).fetchone()
            for label in ("Organ", "Gland", "Tissue", "Nerve")
        }
    # Organ: study known beats the learning mark, so it stays known with its evidence source.
    assert rows["Organ"] == ("known", "evidence", "", True)
    # Gland: study known from the user beats the trainer learning mark.
    assert rows["Gland"] == ("known", "user", "", True)
    # Tissue: the user mark holds the higher state, so it wins with its evidence and time.
    assert rows["Tissue"] == ("known", "user", "mine", True)
    # Nerve: a tie, and the user mark holds the state, so the source becomes user and the note comes too.
    assert rows["Nerve"] == ("learning", "user", "nerve note", True)


def test_c3_every_mark_keeps_one_history_row_even_when_it_lost(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        _apply_0043(conn, db)
        organ = conn.execute(
            "SELECT kind, to_state, detail, at = %s::timestamptz FROM study_known_history "
            "WHERE user_id = %s AND concept_id = %s AND reason = 'carried_0043' AND kind = 'mark'",
            (T2, ids["user"], ids["Organ"]),
        ).fetchall()
        gland = conn.execute(
            "SELECT kind, to_state, detail FROM study_known_history "
            "WHERE user_id = %s AND concept_id = %s AND reason = 'carried_0043' AND to_state IS NOT NULL",
            (ids["user"], ids["Gland"]),
        ).fetchall()
        mark_rows = _count(
            conn,
            "SELECT count(*) FROM study_known_history WHERE reason = 'carried_0043' "
            "AND kind IN ('mark', 'course') AND to_state IS NOT NULL",
        )
    # Organ's learning mark lost to known, and its row still reads as learning with its note and time.
    assert organ == [("mark", "learning", "organ note", True)]
    # Gland's trainer mark lost too: one course row with its state and note.
    assert gland == [("course", "learning", "gland")]
    # Six marks, six history rows.
    assert mark_rows == 6


def test_c4_past_evidence_is_carried_without_changing_state(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        _apply_0043(conn, db)
        attempts = conn.execute(
            "SELECT concept_id, kind, outcome, to_state, to_confidence FROM study_known_history "
            "WHERE reason = 'carried_0043' AND attempt_id IS NOT NULL ORDER BY kind"
        ).fetchall()
        exam = conn.execute(
            "SELECT concept_id, kind, outcome, to_state FROM study_known_history "
            "WHERE reason = 'carried_0043' AND kind = 'exam'"
        ).fetchall()
        trainer = conn.execute(
            "SELECT concept_id, outcome, to_state FROM study_known_history "
            "WHERE reason = 'carried_0043' AND kind = 'course' AND attempt_id IS NULL "
            "AND to_state IS NULL ORDER BY outcome"
        ).fetchall()
        organ_state = conn.execute(
            "SELECT state, source FROM study_known WHERE user_id = %s AND concept_id = %s",
            (ids["user"], ids["Organ"]),
        ).fetchone()
    # The named attempt (Tissue, cold_test) is not carried again; the source quiz is.
    # The quiz attempt is carried as study_quiz, the kind the learning record uses for a quiz.
    assert attempts == [
        (ids["Organ"], "explain_back", "wrong", None, None),
        (ids["Nerve"], "source_quiz", "correct", None, None),
        (ids["Organ"], "study_quiz", "correct", None, None),
    ]
    # The confirmed exam answer is carried; the unconfirmed one is not.
    assert exam == [(ids["Gland"], "exam", "correct", None)]
    # Trainer evidence on the live course is carried; the deleted course's row is not mapped.
    assert trainer == [(ids["Gland"], "correct", None), (ids["Gland"], "wrong", None)]
    # Carried evidence raised nothing: Organ keeps the known state it had.
    assert organ_state == ("known", "evidence")


def test_c5_new_history_rows_equal_the_mappable_source_rows(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        before = _count(
            conn, "SELECT count(*) FROM study_known_history WHERE user_id = %s", (ids["user"],)
        )
        _apply_0043(conn, db)
        after = _count(
            conn, "SELECT count(*) FROM study_known_history WHERE user_id = %s", (ids["user"],)
        )
        trainer_left = _count(
            conn,
            "SELECT count(*) FROM trainer_evidence WHERE user_id = %s AND course_id IS NULL",
            (ids["user"],),
        )
    # Mappable sources: 6 marks, 3 attempts (the named one is excluded), 2 trainer rows, 1 confirmed exam answer.
    assert after - before == 6 + 3 + 2 + 1
    # The evidence of the deleted course stays in its table.
    assert trainer_left == 1


def test_c9_every_history_row_after_0043_has_a_known_kind_and_outcome(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn)
        for mode in ATTEMPT_MODES:
            attempt = _one(
                conn,
                "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, verdict, grader) "
                "VALUES (%s, %s, %s, 'recall', 'partial', 'exact') RETURNING id",
                (ids["user"], ids["Organ"], mode),
            )
            conn.execute(
                "INSERT INTO study_known_history (user_id, concept_id, from_state, to_state, to_confidence, "
                "reason, attempt_id, at) VALUES (%s, %s, 'learning', 'known', 'provisional', %s, %s, %s::timestamptz)",
                (ids["user"], ids["Organ"], mode, attempt, T1),
            )
        for reason in REASONS_WITHOUT_ATTEMPT:
            conn.execute(
                "INSERT INTO study_known_history (user_id, concept_id, from_state, to_state, to_confidence, "
                "reason, at) VALUES (%s, %s, 'known', 'learning', 'provisional', %s, %s::timestamptz)",
                (ids["user"], ids["Gland"], reason, T1),
            )
        _apply_0043(conn, db)
        without_attempt = conn.execute(
            "SELECT reason, kind, outcome FROM study_known_history "
            "WHERE attempt_id IS NULL AND reason <> 'carried_0043'"
        ).fetchall()
        with_attempt = conn.execute(
            "SELECT reason, kind, outcome FROM study_known_history "
            "WHERE attempt_id IS NOT NULL AND reason <> 'carried_0043'"
        ).fetchall()
        rows = conn.execute("SELECT kind, outcome FROM study_known_history").fetchall()
    assert rows
    unknown = [row for row in rows if row[0] not in KINDS or row[1] not in OUTCOMES]
    assert unknown == []
    assert sorted(without_attempt) == sorted(EXPECTED_WITHOUT_ATTEMPT)
    assert sorted(with_attempt) == sorted(EXPECTED_WITH_ATTEMPT)


def test_c6_concept_marks_is_dropped_and_kept_rows_stay(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _seed(conn)
        kept_before = {table: _rows(conn, table) for table in KEPT_TABLES}
        _apply_0043(conn, db)
        kept_after = {table: _rows(conn, table) for table in KEPT_TABLES}
        live = _tables(conn)
    assert "concept_marks" not in live
    assert all(kept_before.values()), "every kept table needs a seeded row"
    assert kept_after == kept_before


def test_c7_down_rebuilds_marks_and_round_trip_gives_the_same_record(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, full=False)
        _apply_0043(conn, db)
        known_first = _rows(conn, "study_known")
        history_first = _history(conn)
        assert rollback(conn, db.migrations_dir) == VERSION
        rebuilt = conn.execute(
            "SELECT concept_id, state, source, evidence FROM concept_marks ORDER BY concept_id"
        ).fetchall()
        carried_left = _count(
            conn, "SELECT count(*) FROM study_known_history WHERE reason = 'carried_0043'"
        )
        _apply_0043(conn, db)
        known_second = _rows(conn, "study_known")
        history_second = _history(conn)
    assert sorted(rebuilt) == sorted(
        [
            (ids["Cell"], "known", "user", "cell note"),
            (ids["Cyte"], "learning", "trainer", "from course"),
            (ids["Tissue"], "known", "user", "mine"),
            (ids["Nerve"], "learning", "user", "nerve note"),
            (ids["Organ"], "learning", "user", "organ note"),
            (ids["Gland"], "learning", "trainer", "gland"),
        ]
    )
    assert carried_left == 0
    assert known_second == known_first
    assert history_second == history_first


def test_c8_database_without_any_row_migrates(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _apply_0043(conn, db)
        live = _tables(conn)
        history_rows = _count(conn, "SELECT count(*) FROM study_known_history")
    assert "concept_marks" not in live
    assert history_rows == 0
