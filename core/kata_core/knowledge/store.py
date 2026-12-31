"""Trainer mastery storage: concept scores and the hold on a person's mark (D9).

The rules live in knowledge.mastery (pure). This module reads and writes score rows and journals
every trainer update. It never writes the concept state: the caller records that through the
learning record. Every query filters by user_id. The caller passes the clock and every number.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from kata_core.journal.store import write_entry
from kata_core.knowledge import mastery
from kata_core.storage.concept_merges import effective_state
from kata_core.storage.concepts import concept_mark_source, concept_visible
from kata_core.storage.learning_record import NEW_STATE

TRAINER_UPDATE_KIND = "knowledge.trainer_update"


@dataclass(frozen=True)
class Mastery:
    score: float
    contrary_rows: int


@dataclass(frozen=True)
class EvidenceDelta:
    """What one evidence delta left: the new state, and whether a person's mark held against it."""

    state: str
    held: bool


def get_mastery(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> Mastery | None:
    """Stored mastery of `user_id` on `concept_id`, or None when the trainer has not scored it."""
    row = conn.execute(
        "SELECT score, contrary_rows FROM concept_mastery WHERE user_id = %s AND concept_id = %s FOR UPDATE",
        (user_id, concept_id),
    ).fetchone()
    if row is None:
        return None
    return Mastery(score=float(row[0]), contrary_rows=int(row[1]))


def set_mastery(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    score: float,
    contrary_rows: int,
    at: datetime,
) -> None:
    """Upsert the mastery of `user_id` on `concept_id`. Raises ValueError when score is not in [0, 1]."""
    if not 0.0 <= score <= 1.0:
        raise ValueError(f"score must be in [0, 1], got {score}")
    conn.execute(
        "INSERT INTO concept_mastery (user_id, concept_id, score, contrary_rows, updated_at) "
        "VALUES (%s, %s, %s, %s, %s) "
        "ON CONFLICT (user_id, concept_id) DO UPDATE SET "
        "score = EXCLUDED.score, contrary_rows = EXCLUDED.contrary_rows, updated_at = EXCLUDED.updated_at",
        (user_id, concept_id, score, contrary_rows, at),
    )


def reset_contrary_count(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> bool:
    """Set the contrary count of `user_id` on `concept_id` back to 0. True when a mastery row existed."""
    row = conn.execute(
        "UPDATE concept_mastery SET contrary_rows = 0 WHERE user_id = %s AND concept_id = %s "
        "RETURNING user_id",
        (user_id, concept_id),
    ).fetchone()
    return row is not None


def apply_evidence_delta(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    d_ok: int,
    d_bad: int,
    *,
    at: datetime,
    step: float,
    max_step: float,
    known: float,
    learning: float,
    hold: int,
    bases: Mapping[str, float],
) -> EvidenceDelta:
    """Score one concept from evidence. Returns the state the score gives and whether a person's
    mark held against it. The caller records that state; this function writes no concept state.

    Writes the mastery and one journal row of kind TRAINER_UPDATE_KIND. With no mastery row, the
    score starts from the base of the state the concept has from any source (effective_state; New
    when it has none). The hold reads the person's mark: a user mark that disagrees holds (held is
    True) until `hold` contrary updates exist, and then the state is not held.
    Raises LookupError when the concept is not visible to `user_id`.
    """
    if not concept_visible(conn, user_id, concept_id):
        raise LookupError(f"concept {concept_id} is not visible to user {user_id}")
    mark = concept_mark_source(conn, user_id, concept_id)
    stored = get_mastery(conn, user_id, concept_id)
    if stored is None:
        current = effective_state(conn, user_id, concept_id) or NEW_STATE
        start = mastery.base_score(current, bases)
        contrary = 0
    else:
        start = stored.score
        contrary = stored.contrary_rows
    score = mastery.apply(start, mastery.step_delta(d_ok, d_bad, step, max_step))
    state = mastery.state_for(score, known, learning)

    held = False
    if mark is None or mark[1] == "trainer":
        contrary = 0
    elif state == mark[0]:
        contrary = 0
    else:
        contrary += 1
        if mastery.hold_overrides(range(contrary), hold):
            contrary = 0
        else:
            held = True

    set_mastery(conn, user_id, concept_id, score, contrary, at)
    write_entry(
        conn,
        user_id,
        TRAINER_UPDATE_KIND,
        {"concept_id": concept_id, "score": score, "state": state, "held": held},
        at,
    )
    return EvidenceDelta(state, held)
