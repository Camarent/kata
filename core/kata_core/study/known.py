"""Known-concept reads (L8, L9): the known state of each concept of a user, after concept merges.

Every read goes through the `concept_state` view, so the merge rule lives in one place: a concept
shows the state of its canonical concept, the person's own mark on the canonical concept wins, else
the strongest state and then the strongest confidence. Writes go through
`kata_core.storage.learning_record`; this module writes nothing.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import psycopg

from kata_core.graph import identity

LOCK_KEY_PREFIX = "study_known:"
LOCK_KEY_SEED = 0
DEFAULT_STATE = "new"
DEFAULT_CONFIDENCE = "provisional"
LEARNING_STATE = "learning"
KNOWN_STATE = "known"

STATE_RANK: dict[str, int] = {"new": 0, "learning": 1, "known": 2}
CONFIDENCE_RANK: dict[str, int] = {"provisional": 0, "confirmed": 1, "built": 2}


@dataclass(frozen=True, slots=True)
class Known:
    """The known state of one user and one canonical concept."""

    concept_id: int
    state: str
    confidence: str
    basis: str | None


def get_known(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> Known | None:
    """Return the known state of `concept_id` for `user_id`, following merges. None when unset."""
    canonical = identity.canonical_id(conn, user_id, concept_id)
    row = conn.execute(
        "SELECT live_id, state, confidence, basis FROM concept_state "
        "WHERE user_id = %s AND live_id = %s LIMIT 1",
        (user_id, canonical),
    ).fetchone()
    if row is None:
        return None
    return Known(concept_id=int(row[0]), state=str(row[1]), confidence=str(row[2]), basis=row[3])


def known_for_user(conn: psycopg.Connection[Any], user_id: int) -> list[Known]:
    """Return every known concept of `user_id`, ordered by concept id, following merges.

    One row per canonical concept, read from `concept_state`. Other users are never read.
    """
    rows = conn.execute(
        "SELECT DISTINCT ON (live_id) live_id, state, confidence, basis FROM concept_state "
        "WHERE user_id = %s ORDER BY live_id",
        (user_id,),
    ).fetchall()
    return [
        Known(concept_id=int(live), state=str(state), confidence=str(conf), basis=basis)
        for live, state, conf, basis in rows
    ]
