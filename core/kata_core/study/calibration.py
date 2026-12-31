"""Calibration probe (task-17): binary search for the highest concept of a chain the learner knows.

The chain is the target concept plus its transitive requires concepts, foundation first. Each probe
asks the concept at the middle of the open bracket: a correct answer moves the bracket up, a wrong
one moves it down. The run stops when the bracket closes (the lost point is found), or at the
question cap, or at the minute cap.

The probe functions are pure: the caller passes `now` (timezone-aware UTC). The database functions
are `load_requires`, the run store (`create_run`, `read_run`, `save_run`) and
`finish_probe`; they go through the graph read, the run rows and the known store. The run lives in
the store so that a client cannot reset its question count or its start time.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from kata_core.graph import identity
from kata_core.storage.learning_record import Evidence, record_evidence
from kata_core.study.known import known_for_user

CALIBRATION_REASON = "calibration"
CALIBRATION_BASIS = "calibration"
CALIBRATION_EVIDENCE_KIND = "calibration"
CALIBRATION_OUTCOME = "correct"
CALIBRATED_STATE = "known"
CALIBRATED_CONFIDENCE = "provisional"
# Rows at these confidences keep their state and confidence under a calibration result.
PROTECTED_CONFIDENCES = frozenset({"confirmed", "built"})
REQUIRES_KIND = "requires"
# A calibration run is a study_conversations row in this mode; its state column holds the bracket.
RUN_MODE = "calibrate"
SECONDS_PER_MINUTE = 60


class CalibrationRefused(ValueError):
    """A probe or an answer asked past the question cap, the minute cap or a closed bracket."""


@dataclass(frozen=True, slots=True)
class ProbeState:
    """One calibration run. `low` is the index of the highest correct probe (-1 when none), `high`
    the index of the lowest wrong one (len(chain) when none). `chain` holds concept ids, foundation
    first."""

    user_id: int
    chain: tuple[int, ...]
    low: int
    high: int
    asked: int
    max_questions: int
    started_at: datetime
    max_minutes: int


def chain_for(target: int, prerequisites: Mapping[int, Sequence[int]]) -> tuple[int, ...]:
    """Return `target` and its transitive prerequisites, prerequisites first.

    A requires cycle is cut where it closes: each concept appears once and the walk ends there.
    """
    order: list[int] = []
    done: set[int] = set()
    on_path: set[int] = set()
    stack: list[tuple[int, bool]] = [(target, False)]
    while stack:
        node, leaving = stack.pop()
        if leaving:
            on_path.discard(node)
            order.append(node)
            done.add(node)
            continue
        if node in done or node in on_path:
            continue
        on_path.add(node)
        stack.append((node, True))
        for prerequisite in reversed(prerequisites.get(node, ())):
            if prerequisite not in done and prerequisite not in on_path:
                stack.append((prerequisite, False))
    return tuple(order)


def start_probe(
    *,
    user_id: int,
    chain: tuple[int, ...],
    max_questions: int,
    max_minutes: int,
    started_at: datetime,
) -> ProbeState:
    """Return a run with no answers yet over `chain`. Raises ValueError for an empty chain."""
    if not chain:
        raise ValueError("calibration chain must hold at least the target concept")
    return ProbeState(
        user_id=user_id,
        chain=chain,
        low=-1,
        high=len(chain),
        asked=0,
        max_questions=max_questions,
        started_at=started_at,
        max_minutes=max_minutes,
    )


def next_probe(state: ProbeState, now: datetime) -> int | None:
    """Return the concept id to ask next, or None when the run is over (bracket closed or cap hit)."""
    if _is_over(state, now):
        return None
    return state.chain[_middle(state)]


def record_answer(state: ProbeState, correct: bool, now: datetime) -> ProbeState:
    """Return the run after one answer on the probed concept. Raises CalibrationRefused past the cap."""
    if _is_over(state, now):
        raise CalibrationRefused(
            f"calibration is over after {state.asked} of {state.max_questions} questions "
            f"({_over_reason(state, now)})"
        )
    middle = _middle(state)
    if correct:
        return _replace_bracket(state, low=middle)
    return _replace_bracket(state, high=middle)


def known_concepts(state: ProbeState) -> tuple[int, ...]:
    """Return the concepts at or below the highest correct probe, foundation first."""
    return state.chain[: state.low + 1]


def finish_probe(conn: psycopg.Connection[Any], state: ProbeState) -> list[int]:
    """Record the run's result as calibration evidence. Returns the concept ids whose row changed.

    Each concept in `known_concepts` gets one evidence row of kind calibration. A row already at
    confirmed or built confidence keeps its state and confidence; it still gets the evidence row.
    Any other concept is recorded as known with provisional confidence and basis calibration. The
    write goes through `record_evidence`, which never lowers a state.
    """
    current = {known.concept_id: known for known in known_for_user(conn, state.user_id)}
    changed: list[int] = []
    for concept_id in known_concepts(state):
        row = current.get(concept_id)
        if row is not None and row.confidence in PROTECTED_CONFIDENCES:
            calibrated_state, calibrated_confidence = row.state, row.confidence
        else:
            calibrated_state, calibrated_confidence = CALIBRATED_STATE, CALIBRATED_CONFIDENCE
        recorded = record_evidence(
            conn,
            state.user_id,
            concept_id,
            Evidence(
                kind=CALIBRATION_EVIDENCE_KIND,
                outcome=CALIBRATION_OUTCOME,
                state=calibrated_state,
                confidence=calibrated_confidence,
                basis=CALIBRATION_BASIS,
                detail=CALIBRATION_REASON,
            ),
        )
        if recorded.changed:
            changed.append(concept_id)
    return changed


@dataclass(frozen=True, slots=True)
class StoredRun:
    """A run read from the store. `state` has the stored bracket and start time, and the caps the
    caller passed. `ended` is True once the run has written its result."""

    run_id: int
    state: ProbeState
    ended: bool


def create_run(conn: psycopg.Connection[Any], state: ProbeState) -> int:
    """Store a new open run from `state` and return its id."""
    row = conn.execute(
        "INSERT INTO study_conversations (user_id, mode, state) VALUES (%s, %s, %s) RETURNING id",
        (state.user_id, RUN_MODE, _dump_state(state)),
    ).fetchone()
    if row is None:
        raise RuntimeError("calibration run insert returned no row")
    return int(row[0])


def read_run(
    conn: psycopg.Connection[Any],
    user_id: int,
    run_id: int,
    *,
    max_questions: int,
    max_minutes: int,
    for_update: bool = False,
) -> StoredRun | None:
    """Return the run `run_id` of `user_id`, or None when no such calibration run exists for them.

    The caps come from the caller's config, never from the store. `for_update` locks the row until
    the transaction ends, so two answers to one run cannot both count.
    """
    lock = " FOR UPDATE" if for_update else ""
    row = conn.execute(
        "SELECT state, ended_at IS NOT NULL FROM study_conversations "
        "WHERE id = %s AND user_id = %s AND mode = %s" + lock,
        (run_id, user_id, RUN_MODE),
    ).fetchone()
    if row is None:
        return None
    state = _load_state(str(row[0]), user_id, max_questions, max_minutes)
    return StoredRun(run_id=run_id, state=state, ended=bool(row[1]))


def save_run(conn: psycopg.Connection[Any], run_id: int, state: ProbeState, *, ended: bool) -> None:
    """Store the bracket and count of `state` for `run_id`; set the end time when `ended`."""
    conn.execute(
        "UPDATE study_conversations SET state = %s, updated_at = now(), "
        "ended_at = CASE WHEN %s THEN now() ELSE ended_at END WHERE id = %s",
        (_dump_state(state), ended, run_id),
    )


def _dump_state(state: ProbeState) -> str:
    return json.dumps(
        {
            "chain": list(state.chain),
            "low": state.low,
            "high": state.high,
            "asked": state.asked,
            "started_at": state.started_at.isoformat(),
        }
    )


def _load_state(text: str, user_id: int, max_questions: int, max_minutes: int) -> ProbeState:
    data = json.loads(text)
    return ProbeState(
        user_id=user_id,
        chain=tuple(int(concept) for concept in data["chain"]),
        low=int(data["low"]),
        high=int(data["high"]),
        asked=int(data["asked"]),
        max_questions=max_questions,
        started_at=datetime.fromisoformat(data["started_at"]),
        max_minutes=max_minutes,
    )


def load_requires(conn: psycopg.Connection[Any], user_id: int, target: int) -> dict[int, list[int]]:
    """Return the requires edges reachable from `target` as a map: concept to the concepts it requires.

    The target is resolved through `merged_into` first. UNION (not UNION ALL) ends the recursion on
    a cycle.
    """
    canonical = identity.canonical_id(conn, user_id, target)
    rows = conn.execute(
        "WITH RECURSIVE reach(concept_id) AS ("
        "  SELECT %s::bigint "
        "  UNION "
        "  SELECT e.to_concept_id FROM kg_edges e "
        "  JOIN reach r ON e.from_concept_id = r.concept_id WHERE e.kind = %s"
        ") "
        "SELECT e.from_concept_id, e.to_concept_id FROM kg_edges e "
        "WHERE e.kind = %s AND e.from_concept_id IN (SELECT concept_id FROM reach)",
        (canonical, REQUIRES_KIND, REQUIRES_KIND),
    ).fetchall()
    prerequisites: dict[int, list[int]] = {}
    for source, target_id in rows:
        prerequisites.setdefault(int(source), []).append(int(target_id))
    return prerequisites


def _middle(state: ProbeState) -> int:
    return (state.low + state.high) // 2


def _over_reason(state: ProbeState, now: datetime) -> str:
    """Name why the run is over: closed bracket, question cap or minute cap; empty when not over."""
    if state.high - state.low <= 1:
        return "bracket closed"
    if state.asked >= state.max_questions:
        return "question cap reached"
    elapsed = (now - state.started_at).total_seconds()
    if elapsed >= state.max_minutes * SECONDS_PER_MINUTE:
        return "minute cap reached"
    return ""


def _is_over(state: ProbeState, now: datetime) -> bool:
    return bool(_over_reason(state, now))


def _replace_bracket(
    state: ProbeState, *, low: int | None = None, high: int | None = None
) -> ProbeState:
    return ProbeState(
        user_id=state.user_id,
        chain=state.chain,
        low=state.low if low is None else low,
        high=state.high if high is None else high,
        asked=state.asked + 1,
        max_questions=state.max_questions,
        started_at=state.started_at,
        max_minutes=state.max_minutes,
    )
