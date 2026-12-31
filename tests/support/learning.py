"""Learning-record test helpers: the helpers tests use to read and seed the learning record.

Each helper takes the connection of the test. The readers go through the concept_state view, the
state each concept shows. Every row it reads or writes lives in the scratch database of that test,
so the helpers clean up nothing of their own.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

import psycopg
from kata_core.storage.learning_record import Evidence, record_evidence

SEED_REASON = "test seed"
SEED_KIND = "mark"
SEED_OUTCOME = "set"


def mark_of(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> tuple[str, str] | None:
    """Return (state, source) of the concept mark of `user_id` on `concept_id`, or None."""
    row = conn.execute(
        "SELECT state, source FROM concept_state WHERE user_id = %s AND concept_id = %s",
        (user_id, concept_id),
    ).fetchone()
    return None if row is None else (str(row[0]), str(row[1]))


def mark_note(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str | None:
    """Return the evidence text of the concept mark of `user_id` on `concept_id`, or None."""
    row = conn.execute(
        "SELECT evidence FROM concept_state WHERE user_id = %s AND concept_id = %s",
        (user_id, concept_id),
    ).fetchone()
    return None if row is None else str(row[0])


def marks_of_user(conn: psycopg.Connection[Any], user_id: int) -> dict[int, str]:
    """Return the concept marks of `user_id` as {concept_id: state}."""
    rows = conn.execute(
        "SELECT concept_id, state FROM concept_state WHERE user_id = %s", (user_id,)
    ).fetchall()
    return {int(concept_id): str(state) for concept_id, state in rows}


def all_marks(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    """Return every concept mark row in full, ordered by its first two columns."""
    return conn.execute("SELECT * FROM concept_state ORDER BY 1, 2").fetchall()


def mark_count(conn: psycopg.Connection[Any]) -> int:
    """Return the number of concept mark rows."""
    row = conn.execute("SELECT count(*) FROM concept_state").fetchone()
    assert row is not None
    return int(row[0])


def exam_evidence(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int
) -> list[tuple[str, str]]:
    """Return (outcome, detail) of every exam evidence row of `user_id` on `concept_id`, oldest first."""
    rows = conn.execute(
        "SELECT outcome, detail FROM study_known_history "
        "WHERE user_id = %s AND concept_id = %s AND kind = 'exam' ORDER BY id",
        (user_id, concept_id),
    ).fetchall()
    return [(str(outcome), str(detail)) for outcome, detail in rows]


def open_lower_question_detail(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int
) -> str | None:
    """Return the detail of the history row the open lower question of `concept_id` points at, or None."""
    row = conn.execute(
        "SELECT h.detail FROM study_lower_questions q "
        "JOIN study_known_history h ON h.id = q.history_id "
        "WHERE q.user_id = %s AND q.concept_id = %s AND q.status = 'open'",
        (user_id, concept_id),
    ).fetchone()
    return None if row is None else str(row[0])


def backdate_mark(conn: psycopg.Connection[Any], concept_id: int, at: datetime) -> None:
    """Set `updated_at` of every learning row on `concept_id` to `at`, and commit."""
    conn.execute("UPDATE study_known SET updated_at = %s WHERE concept_id = %s", (at, concept_id))
    conn.commit()


def seed_known(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    state: str,
    confidence: str,
    basis: str | None,
) -> None:
    """Set the known state of `concept_id` for `user_id` through the learning record writer."""
    record_evidence(
        conn,
        user_id,
        concept_id,
        Evidence(
            kind=SEED_KIND,
            outcome=SEED_OUTCOME,
            state=state,
            confidence=confidence,
            basis=basis,
            detail=SEED_REASON,
        ),
    )
