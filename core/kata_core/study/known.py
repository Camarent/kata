"""Known-concept store (L8, L9): study_known state and confidence per user and concept.

`set_known` writes the row and one study_known_history row per change, in one transaction.
State and confidence go down only for the reasons in `LOWERING_REASONS`; a lower request on
another reason is ignored. `lower_after_failed_answer` is the one caller that lowers a known
concept after a failed answer. Concept ids follow `merged_into` on write and on read.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import psycopg

from kata_core.graph.concepts import canonical_concept_id

COLD_TEST_REASON = "cold_test"
FAILED_ANSWER_REASON = "failed_answer"
# Reasons that may lower a stored state or confidence. Any other reason keeps the stored value.
LOWERING_REASONS = frozenset({COLD_TEST_REASON, FAILED_ANSWER_REASON})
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


def set_known(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    state: str,
    confidence: str,
    basis: str | None,
    reason: str,
    attempt_id: int | None = None,
) -> bool:
    """Set the known state of `concept_id` for `user_id`. Returns True when the row changed.

    Unless `reason` is in `LOWERING_REASONS`, a state or confidence lower than the stored one is
    kept at the stored value. A request that changes nothing writes no history row. A per-user
    advisory lock serialises writers, so the first insert cannot race a lower request.
    Raises ValueError on an unknown state or confidence name.
    """
    if state not in STATE_RANK:
        raise ValueError(f"unknown known state {state!r}")
    if confidence not in CONFIDENCE_RANK:
        raise ValueError(f"unknown known confidence {confidence!r}")
    with conn.transaction():
        conn.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s, %s))",
            (f"{LOCK_KEY_PREFIX}{user_id}", LOCK_KEY_SEED),
        )
        canonical = canonical_concept_id(conn, concept_id)
        row, stale = _stored_strongest(conn, user_id, canonical)
        from_state: str | None = None
        from_confidence: str | None = None
        if row is None:
            cur_state, cur_confidence = DEFAULT_STATE, DEFAULT_CONFIDENCE
        else:
            cur_state, cur_confidence = row
            from_state, from_confidence = cur_state, cur_confidence
        if reason in LOWERING_REASONS:
            new_state, new_confidence = state, confidence
        else:
            new_state = _no_lower(cur_state, state, STATE_RANK)
            new_confidence = _no_lower(cur_confidence, confidence, CONFIDENCE_RANK)
        if row is not None and (new_state, new_confidence) == (cur_state, cur_confidence):
            return False
        if reason in LOWERING_REASONS and stale:
            # Rows under merged-away ids would out-rank the lowered canonical row on read.
            # Each one gets a history row before it goes.
            for stale_id, stale_state, stale_confidence in stale:
                _write_history(
                    conn,
                    user_id,
                    stale_id,
                    (stale_state, stale_confidence),
                    (new_state, new_confidence),
                    reason,
                    attempt_id,
                )
            conn.execute(
                "DELETE FROM study_known WHERE user_id = %s AND concept_id = ANY(%s)",
                (user_id, [stale_id for stale_id, _state, _confidence in stale]),
            )
        conn.execute(
            "INSERT INTO study_known (user_id, concept_id, state, confidence, basis, updated_at) "
            "VALUES (%s, %s, %s, %s, %s, now()) "
            "ON CONFLICT (user_id, concept_id) DO UPDATE SET state = EXCLUDED.state, "
            "confidence = EXCLUDED.confidence, basis = EXCLUDED.basis, updated_at = now()",
            (user_id, canonical, new_state, new_confidence, basis),
        )
        _write_history(
            conn,
            user_id,
            canonical,
            (from_state, from_confidence),
            (new_state, new_confidence),
            reason,
            attempt_id,
        )
    return True


def _user_rows(
    conn: psycopg.Connection[Any], user_id: int
) -> list[tuple[int, int, str, str, str | None]]:
    """Return (concept_id, canonical id, state, confidence, basis) per row of the user.

    The canonical id comes from one recursive query on kg_concepts.merged_into. A row whose
    chain has no end (a merge cycle) keeps its own id.
    """
    rows = conn.execute(
        "WITH RECURSIVE chain(start_id, id, merged_into) AS ("
        " SELECT k.concept_id, c.id, c.merged_into FROM study_known k"
        " JOIN kg_concepts c ON c.id = k.concept_id WHERE k.user_id = %(u)s"
        " UNION"
        " SELECT ch.start_id, c.id, c.merged_into FROM chain ch"
        " JOIN kg_concepts c ON c.id = ch.merged_into)"
        " SELECT k.concept_id, COALESCE(e.id, k.concept_id), k.state, k.confidence, k.basis"
        " FROM study_known k LEFT JOIN chain e"
        " ON e.start_id = k.concept_id AND e.merged_into IS NULL"
        " WHERE k.user_id = %(u)s ORDER BY k.concept_id",
        {"u": user_id},
    ).fetchall()
    return [(int(r[0]), int(r[1]), str(r[2]), str(r[3]), r[4]) for r in rows]


def _stored_strongest(
    conn: psycopg.Connection[Any], user_id: int, canonical: int
) -> tuple[tuple[str, str] | None, list[tuple[int, str, str]]]:
    """Return the strongest (state, confidence) among the user's rows that map to `canonical`.

    Also return (concept_id, state, confidence) of the mapped rows that sit under a merged-away
    id (the canonical row itself is not listed). The caller holds the per-user lock.
    """
    best: tuple[int, int] | None = None
    found: tuple[str, str] | None = None
    stale: list[tuple[int, str, str]] = []
    for concept_id, row_canonical, state, confidence, _basis in _user_rows(conn, user_id):
        if row_canonical != canonical:
            continue
        if concept_id != canonical:
            stale.append((concept_id, state, confidence))
        rank = (STATE_RANK[state], CONFIDENCE_RANK[confidence])
        if best is None or rank > best:
            best, found = rank, (state, confidence)
    return found, stale


def _write_history(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    before: tuple[str | None, str | None],
    after: tuple[str, str],
    reason: str,
    attempt_id: int | None,
) -> None:
    conn.execute(
        "INSERT INTO study_known_history (user_id, concept_id, from_state, to_state, "
        "from_confidence, to_confidence, reason, attempt_id) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
        (user_id, concept_id, before[0], after[0], before[1], after[1], reason, attempt_id),
    )


def _no_lower(current: str, requested: str, rank: dict[str, int]) -> str:
    return requested if rank[requested] >= rank[current] else current


def lower_after_failed_answer(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    reason: str,
    attempt_id: int | None,
) -> bool:
    """Lower a known concept to learning after a failed answer. Returns True when the row changed.

    Only a known concept moves: a new, learning or unset concept is left alone. Confidence and
    basis are kept. `reason` must be in `LOWERING_REASONS`; raises ValueError otherwise.
    """
    if reason not in LOWERING_REASONS:
        raise ValueError(f"reason {reason!r} does not lower a known concept")
    current = get_known(conn, user_id, concept_id)
    if current is None or current.state != KNOWN_STATE:
        return False
    return set_known(
        conn,
        user_id,
        concept_id,
        LEARNING_STATE,
        current.confidence,
        current.basis,
        reason,
        attempt_id,
    )


def get_known(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> Known | None:
    """Return the known state of `concept_id` for `user_id`, following merges. None when unset.

    Rows written before a merge keep the merged-away id, so the answer comes from the same
    resolved list as `known_for_user`.
    """
    canonical = canonical_concept_id(conn, concept_id)
    for known in known_for_user(conn, user_id):
        if known.concept_id == canonical:
            return known
    return None


def known_for_user(conn: psycopg.Connection[Any], user_id: int) -> list[Known]:
    """Return every known concept of `user_id`, ordered by concept id, following merges.

    Rows written before a merge keep the merged-away id, so each row maps to its canonical id
    in one query. Rows that land on one canonical id collapse to the strongest one
    (higher state, then higher confidence). Other users are never read.
    """
    best: dict[int, Known] = {}
    for _id, canonical, state, confidence, basis in _user_rows(conn, user_id):
        known = Known(concept_id=canonical, state=state, confidence=confidence, basis=basis)
        kept = best.get(canonical)
        if kept is None or _strength(known) > _strength(kept):
            best[canonical] = known
    return [best[concept_id] for concept_id in sorted(best)]


def _strength(known: Known) -> tuple[int, int]:
    return STATE_RANK[known.state], CONFIDENCE_RANK[known.confidence]
