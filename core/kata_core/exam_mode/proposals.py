"""Exam-mode proposals: group the weak analysed signals of a closed session, then confirm or dismiss.

A proposal is a concept the practice exam showed as likely wrong or unsure (target learning), or as
likely right (target known). A concept with both a wrong and a right signal yields only the learning
proposal. Its key is `concept:<id>` for an existing concept, or `name:<topic_id or 0>:<lower name>`
for a name that matched nothing. Proposals are computed at read time from the stored signals; a key
with a stored decision shows that decision. Confirm marks the concept with the proposal's target state
(creating it first when it is still missing). Confirm and dismiss write one decision row per key: the
first answer wins and a repeat call returns it without creating anything.

Nothing here reads the clock. The session must be closed before its proposals are listed.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

import psycopg

from kata_core.exam_mode.errors import SessionOpenError
from kata_core.storage.concept_aliases import resolve_concept
from kata_core.storage.concepts import concept_visible, create_concept
from kata_core.storage.exam_mode import (
    SignalRow,
    StoredDecision,
    get_decision,
    get_session,
    list_signals,
    lock_session,
    put_decision,
)
from kata_core.storage.learning_record import (
    EXAM_KIND,
    EXAM_WRONG_OUTCOME,
    USER_MARK_CONFIDENCE,
    Evidence,
    record_evidence,
    record_mark,
)
from kata_core.storage.taxonomy import topic_visible

WEAK_OUTCOMES = ("likely_wrong", "unsure")
RIGHT_OUTCOME = "likely_right"
ANALYSED = "analysed"
PENDING = "pending"
CONFIRMED = "confirmed"
DISMISSED = "dismissed"
KNOWN = "known"
LEARNING = "learning"
MARK_SOURCE = "user"


EmptyReason = Literal["no_questions", "pending", "not_analysed", "no_concepts"]


class ProposalError(ValueError):
    """The proposal cannot be confirmed as asked: unknown key, or no visible topic for a new concept."""


class SessionNotFoundError(LookupError):
    """The session does not exist or belongs to another user."""


@dataclass(frozen=True)
class Proposal:
    key: str
    concept_id: int | None
    topic_id: int | None
    name: str | None
    target: str
    decision: StoredDecision | None


def _name_key(topic_id: int | None, name: str) -> str:
    return f"name:{topic_id or 0}:{name.lower()}"


def _offer(found: dict[str, Proposal], proposal: Proposal) -> None:
    """Keep the first proposal per key; a learning proposal replaces a known one for the same key."""
    current = found.get(proposal.key)
    if current is None or (proposal.target == LEARNING and current.target == KNOWN):
        found[proposal.key] = proposal


def _closed_session(conn: psycopg.Connection[Any], user_id: int, session_id: int) -> None:
    session = get_session(conn, user_id, session_id)
    if session is None:
        raise SessionNotFoundError(f"exam session {session_id} not found")
    if session.ended_at is None:
        raise SessionOpenError(f"exam session {session_id} is still open")


def _target(outcome: str) -> str:
    return KNOWN if outcome == RIGHT_OUTCOME else LEARNING


def _candidates(conn: psycopg.Connection[Any], session_id: int) -> dict[str, Proposal]:
    """Weak and right analysed signals grouped by key, in position order. Decisions are not read here."""
    found: dict[str, Proposal] = {}
    for signal in list_signals(conn, session_id):
        if signal.status != ANALYSED or signal.outcome not in (*WEAK_OUTCOMES, RIGHT_OUTCOME):
            continue
        target = _target(signal.outcome)
        for concept_id in signal.concept_ids:
            key = f"concept:{concept_id}"
            _offer(found, Proposal(key, concept_id, signal.topic_id, None, target, None))
        for name in signal.proposed_names:
            key = _name_key(signal.topic_id, name)
            _offer(found, Proposal(key, None, signal.topic_id, name, target, None))
    return found


def list_proposals(conn: psycopg.Connection[Any], user_id: int, session_id: int) -> list[Proposal]:
    """The session's proposals with their stored decision. Raises while the session is open."""
    _closed_session(conn, user_id, session_id)
    proposals: list[Proposal] = []
    for proposal in _candidates(conn, session_id).values():
        stored = get_decision(conn, session_id, proposal.key)
        proposals.append(
            Proposal(
                proposal.key,
                proposal.concept_id,
                proposal.topic_id,
                proposal.name,
                proposal.target,
                stored,
            )
        )
    return proposals


def empty_reason(
    conn: psycopg.Connection[Any], user_id: int, session_id: int
) -> EmptyReason | None:
    """Why the closed session has no proposals, or None when it has some. Raises while it is open.

    no_questions: no signal at all; pending: none analysed yet and some pending; not_analysed: none
    analysed and none pending; no_concepts: analysed signals, but none yields a proposal.
    """
    _closed_session(conn, user_id, session_id)
    if _candidates(conn, session_id):
        return None
    statuses = {signal.status for signal in list_signals(conn, session_id)}
    if not statuses:
        return "no_questions"
    if ANALYSED in statuses:
        return "no_concepts"
    if PENDING in statuses:
        return "pending"
    return "not_analysed"


def _find(conn: psycopg.Connection[Any], session_id: int, key: str) -> Proposal:
    proposal = _candidates(conn, session_id).get(key)
    if proposal is None:
        raise ProposalError(f"no proposal {key!r} in exam session {session_id}")
    return proposal


def _signal_keys(signal: SignalRow) -> set[str]:
    """The proposal keys one analysed signal feeds, the same keys `_candidates` groups by."""
    keys = {f"concept:{concept_id}" for concept_id in signal.concept_ids}
    keys.update(_name_key(signal.topic_id, name) for name in signal.proposed_names)
    return keys


def _wrong_detail(conn: psycopg.Connection[Any], user_id: int, session_id: int, key: str) -> str:
    """Site and the positions of the weak questions that feed proposal `key`. No question text."""
    session = get_session(conn, user_id, session_id)
    if session is None:
        raise SessionNotFoundError(f"exam session {session_id} not found")
    positions = [
        str(signal.position)
        for signal in list_signals(conn, session_id)
        if signal.status == ANALYSED
        and signal.outcome in WEAK_OUTCOMES
        and key in _signal_keys(signal)
    ]
    return (
        f"exam mode at {session.site_host}: {len(positions)} questions answered wrong, "
        f"positions {', '.join(positions)}"
    )


def _mark(
    conn: psycopg.Connection[Any],
    user_id: int,
    session_id: int,
    proposal: Proposal,
    topic_id: int | None,
) -> int:
    """Mark the proposal's concept with its target state, creating it first when it is a name still missing.

    A known target is a user mark. A learning target raises a concept that is not Known to Learning; a
    Known concept stays Known and gets a lowering question that names the weak questions of the session.
    """
    if proposal.concept_id is not None:
        concept_id = proposal.concept_id
        if not concept_visible(conn, user_id, concept_id):
            raise ProposalError(f"concept {concept_id} is not visible to user {user_id}")
    else:
        topic = proposal.topic_id if proposal.topic_id is not None else topic_id
        if topic is None:
            raise ProposalError(f"proposal {proposal.key!r} needs a topic_id")
        if not topic_visible(conn, user_id, topic):
            raise ProposalError(f"topic {topic} is not visible to user {user_id}")
        name = proposal.name or ""
        # Look again: the concept may have been added since the list was shown.
        found = resolve_concept(conn, user_id, topic, name)
        concept_id = (
            found if found is not None else create_concept(conn, topic, name, owner_user_id=user_id)
        )
    if proposal.target == KNOWN:
        record_mark(conn, user_id, concept_id, KNOWN, note=f"exam mode session {session_id}")
    else:
        record_evidence(
            conn,
            user_id,
            concept_id,
            Evidence(
                kind=EXAM_KIND,
                outcome=EXAM_WRONG_OUTCOME,
                state=LEARNING,
                confidence=USER_MARK_CONFIDENCE,
                source=MARK_SOURCE,
                detail=_wrong_detail(conn, user_id, session_id, proposal.key),
                asks_lower=True,
            ),
        )
    return concept_id


def _answer(
    conn: psycopg.Connection[Any],
    user_id: int,
    session_id: int,
    key: str,
    topic_id: int | None,
    decision: str,
) -> StoredDecision:
    # One transaction under the session lock: a concurrent answer waits, then sees the stored decision.
    with conn.transaction():
        lock_session(conn, user_id, session_id)
        _closed_session(conn, user_id, session_id)
        stored = get_decision(conn, session_id, key)
        if stored is not None:
            return stored
        proposal = _find(conn, session_id, key)
        concept_id: int | None = None
        if decision == CONFIRMED:
            concept_id = _mark(conn, user_id, session_id, proposal, topic_id)
        return put_decision(conn, session_id, key, decision, concept_id)


def confirm(
    conn: psycopg.Connection[Any],
    user_id: int,
    session_id: int,
    key: str,
    topic_id: int | None = None,
) -> StoredDecision:
    """Mark the proposal's concept learning. Returns the stored decision; a repeat call changes nothing."""
    return _answer(conn, user_id, session_id, key, topic_id, CONFIRMED)


def dismiss(
    conn: psycopg.Connection[Any],
    user_id: int,
    session_id: int,
    key: str,
    topic_id: int | None = None,
) -> StoredDecision:
    """Record that the owner dropped the proposal. Returns the stored decision; a repeat call changes nothing."""
    return _answer(conn, user_id, session_id, key, topic_id, DISMISSED)
