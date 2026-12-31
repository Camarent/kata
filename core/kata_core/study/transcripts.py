"""Transcripts: a learner pastes a transcript, a tutor offers the concepts in it, the learner accepts or dismisses.

A transcript is stored with its pasted text and queued as a tutor ask with the `transcript` purpose.
When the reply arrives, each OFFER line becomes a study_offers row, matched to a kg concept when a
name resolves. The transcript body is cleared once extracted. This module never creates a kg_ row.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Final

import psycopg

from kata_core.jobs.queue import get_job
from kata_core.study.asks import STUDY_ASK_KIND, TRANSCRIPT, TUTOR, Ask, ask_from_job, queue_ask
from kata_core.study.concept_names import resolve_concept_names
from kata_core.storage.learning_record import DEFAULT_CONFIDENCE, Evidence, record_evidence
from kata_core.study.lines import ParsedLine
from kata_core.study.prompts import build_transcript_prompt
from kata_core.study.settings import study_setting_int

TRANSCRIPT_KEY = "transcript"
OFFER_KIND = "OFFER"
OFFER_WHY_MAX_CHARS = 300
TRANSCRIPT_MAX_CHARS_KEY = "transcript_max_chars"
DEFAULT_TRANSCRIPT_MAX_CHARS = 6000
TRANSCRIPT_STATUS_PENDING: Final = "pending"
TRANSCRIPT_STATUS_EXTRACTED = "extracted"
OFFER_STATUS_OPEN = "open"
OFFER_STATUS_ACCEPTED = "accepted"
OFFER_STATUS_DISMISSED = "dismissed"
LEARNING_STATE = "learning"
TRANSCRIPT_REASON = "transcript_offer"
TRANSCRIPT_EVIDENCE_KIND = "transcript"
TRANSCRIPT_OUTCOME = "correct"


class TranscriptTooLong(ValueError):
    """The pasted text is longer than [study].transcript_max_chars."""


@dataclass(frozen=True, slots=True)
class Offer:
    """One offered concept. `concept_id` is None when the name matched no kg concept."""

    offer_id: int
    transcript_id: int
    concept_id: int | None
    concept_name: str
    why: str
    status: str


def transcript_max_chars() -> int:
    """Return [study].transcript_max_chars, or the default when the config lacks the key."""
    return study_setting_int(TRANSCRIPT_MAX_CHARS_KEY, DEFAULT_TRANSCRIPT_MAX_CHARS)


def queue_transcript(conn: psycopg.Connection[Any], user_id: int, text: str) -> int:
    """Store `text` as a pending transcript and queue its tutor ask. Return the ask's job id.

    Raises ValueError when `text` is empty and TranscriptTooLong when it is over the cap;
    nothing is stored then.
    """
    if not text.strip():
        raise ValueError("transcript text is empty")
    limit = transcript_max_chars()
    if len(text) > limit:
        raise TranscriptTooLong(f"transcript has {len(text)} characters; the limit is {limit}")
    row = conn.execute(
        "INSERT INTO study_transcripts (user_id, status, chars, body) "
        "VALUES (%s, %s, %s, %s) RETURNING id",
        (user_id, TRANSCRIPT_STATUS_PENDING, len(text), text),
    ).fetchone()
    assert row is not None
    transcript_id = int(row[0])
    return queue_ask(
        conn,
        user_id,
        TUTOR,
        TRANSCRIPT,
        build_transcript_prompt(text),
        {TRANSCRIPT_KEY: transcript_id},
    )


def apply_reply(
    conn: psycopg.Connection[Any],
    ask: Ask,
    parsed_lines: Sequence[ParsedLine],
) -> None:
    """Write one study_offers row per OFFER line, then clear the transcript body and mark it extracted.

    A transcript that is no longer pending writes nothing, so a repeated reply adds no offers.
    An OFFER line with an empty name is dropped. A why longer than OFFER_WHY_MAX_CHARS is cut.
    """
    transcript_id = ask.ref_ids[TRANSCRIPT_KEY]
    row = conn.execute(
        "SELECT status FROM study_transcripts WHERE id = %s AND user_id = %s FOR UPDATE",
        (transcript_id, ask.user_id),
    ).fetchone()
    if row is None or row[0] != TRANSCRIPT_STATUS_PENDING:
        return
    for line in parsed_lines:
        if line.kind != OFFER_KIND:
            continue
        name, why = line.fields[0].strip(), line.fields[1][:OFFER_WHY_MAX_CHARS]
        if not name:
            continue
        resolution = resolve_concept_names(conn, ask.user_id, [name])
        concept_id = resolution.concept_ids[0] if resolution.concept_ids else None
        conn.execute(
            "INSERT INTO study_offers (user_id, transcript_id, concept_id, concept_name, why) "
            "VALUES (%s, %s, %s, %s, %s)",
            (ask.user_id, transcript_id, concept_id, name, why),
        )
    conn.execute(
        "UPDATE study_transcripts SET body = '', status = %s WHERE id = %s AND user_id = %s",
        (TRANSCRIPT_STATUS_EXTRACTED, transcript_id, ask.user_id),
    )


def read_offers(
    conn: psycopg.Connection[Any], job_id: int, user_id: int
) -> tuple[str, list[Offer]] | None:
    """Return the ask's job status and the offers of its transcript for `user_id`.

    None for another user's or a missing ask, or a job that is not a transcript ask.
    """
    job = get_job(conn, job_id, user_id)
    if job is None or job.kind != STUDY_ASK_KIND:
        return None
    ask = ask_from_job(job)
    if ask.purpose != TRANSCRIPT:
        return None
    return job.status, list_offers(conn, user_id, ask.ref_ids[TRANSCRIPT_KEY])


def list_offers(conn: psycopg.Connection[Any], user_id: int, transcript_id: int) -> list[Offer]:
    """Return the offers of `transcript_id` that belong to `user_id`, in insert order."""
    rows = conn.execute(
        "SELECT id, transcript_id, concept_id, concept_name, why, status FROM study_offers "
        "WHERE transcript_id = %s AND user_id = %s ORDER BY id",
        (transcript_id, user_id),
    ).fetchall()
    return [_offer(row) for row in rows]


def accept_offer(conn: psycopg.Connection[Any], user_id: int, offer_id: int) -> Offer | None:
    """Accept an open offer. A matched concept moves to learning, never lower. None when no open offer matches."""
    row = conn.execute(
        "UPDATE study_offers SET status = %s WHERE id = %s AND user_id = %s AND status = %s "
        "RETURNING id, transcript_id, concept_id, concept_name, why, status",
        (OFFER_STATUS_ACCEPTED, offer_id, user_id, OFFER_STATUS_OPEN),
    ).fetchone()
    if row is None:
        return None
    offer = _offer(row)
    if offer.concept_id is not None:
        record_evidence(
            conn,
            user_id,
            offer.concept_id,
            Evidence(
                kind=TRANSCRIPT_EVIDENCE_KIND,
                outcome=TRANSCRIPT_OUTCOME,
                state=LEARNING_STATE,
                confidence=DEFAULT_CONFIDENCE,
                detail=TRANSCRIPT_REASON,
            ),
        )
    return offer


def dismiss_offer(conn: psycopg.Connection[Any], user_id: int, offer_id: int) -> Offer | None:
    """Dismiss an open offer. None when no open offer matches."""
    row = conn.execute(
        "UPDATE study_offers SET status = %s WHERE id = %s AND user_id = %s AND status = %s "
        "RETURNING id, transcript_id, concept_id, concept_name, why, status",
        (OFFER_STATUS_DISMISSED, offer_id, user_id, OFFER_STATUS_OPEN),
    ).fetchone()
    return None if row is None else _offer(row)


def _offer(row: Sequence[Any]) -> Offer:
    concept_id = row[2]
    return Offer(
        offer_id=int(row[0]),
        transcript_id=int(row[1]),
        concept_id=None if concept_id is None else int(concept_id),
        concept_name=str(row[3]),
        why=str(row[4]),
        status=str(row[5]),
    )
