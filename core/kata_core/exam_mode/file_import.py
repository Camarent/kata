"""Exam file import: validate the model's parsed questions, keep the preview in RAM, match it read-only.

Nothing here writes a row. `PreviewStore` holds the text-free preview in RAM, capped and expiring;
only `confirm_preview` writes, and only after the owner confirms the kept questions. No text is logged.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from kata_core.config import Config
from kata_core.exam_mode.matching import UNSURE, Analysis, match_analysis, short_name
from kata_core.exam_mode.errors import SessionOpenError
from kata_core.exam_mode.proposals import ANALYSED, RIGHT_OUTCOME
from kata_core.exam_mode.sessions import END_REASON_BUTTON
from kata_core.storage.exam_mode import (
    end_session,
    insert_signal,
    mark_signal,
    open_session,
    open_session_id,
)

PREVIEW_PENDING = "pending"
PREVIEW_READY = "ready"
PREVIEW_EXPIRED = "expired"
STATUS_PENDING = "pending"
# The matcher's wrong-answer outcome; RIGHT_OUTCOME is the right one (matching.OUTCOMES lists all three).
OUTCOME_WRONG = "likely_wrong"
# An imported file has no exam site; the session's site_host column is NOT NULL, so it is "".
IMPORT_SITE_HOST = ""


class ImportFileError(ValueError):
    """The model output does not have the import shape, or a cap is exceeded; nothing is kept."""


@dataclass
class PreviewEntry:
    """One import ticket. `preview` is set when ready, cleared when it expires; `session_id` when confirmed."""

    user_id: int
    state: str
    expires_at: float | None = None
    preview: dict[str, Any] | None = None
    session_id: int | None = None


class PreviewStore:
    """RAM store of import previews: at most `max_items` tickets, each kept `ttl_seconds` from its last change.

    `now` is seconds from the caller's clock, as in the analysis lane. An expired ticket keeps its
    place as a tombstone (state `expired`, no preview) so a read after the TTL answers 410, not 404.
    """

    def __init__(self, max_items: int, ttl_seconds: float) -> None:
        self._max_items = max_items
        self._ttl_seconds = ttl_seconds
        self._entries: dict[int, PreviewEntry] = {}
        self._lock = threading.Lock()

    def put_pending(self, ticket: int, user_id: int, now: float) -> bool:
        """Track `ticket` as pending. False when the store is full and no tombstone can make room.

        A pending ticket expires `ttl_seconds` after this call too, so a ticket whose lane item was
        dropped (never parsed) frees its room instead of holding it until restart.
        """
        with self._lock:
            self._expire(now)
            if len(self._entries) >= self._max_items and not self._drop_tombstone():
                return False
            self._entries[ticket] = PreviewEntry(
                user_id=user_id, state=PREVIEW_PENDING, expires_at=now + self._ttl_seconds
            )
            return True

    def complete(self, ticket: int, preview: dict[str, Any], now: float) -> bool:
        """Make the pending `ticket` ready with `preview`. False when the ticket is not pending."""
        with self._lock:
            self._expire(now)
            entry = self._entries.get(ticket)
            if entry is None or entry.state != PREVIEW_PENDING:
                return False
            entry.state = PREVIEW_READY
            entry.expires_at = now + self._ttl_seconds
            entry.preview = preview
            return True

    def get(self, ticket: int, user_id: int, now: float) -> PreviewEntry | None:
        """The entry for `ticket` when `user_id` owns it, else None (another user's ticket looks absent)."""
        with self._lock:
            self._expire(now)
            entry = self._entries.get(ticket)
            if entry is None or entry.user_id != user_id:
                return None
            return entry

    def discard(self, ticket: int) -> None:
        """Forget `ticket`: used when the lane refuses the item after the ticket was tracked."""
        with self._lock:
            self._entries.pop(ticket, None)

    def mark_confirmed(self, entry: PreviewEntry, session_id: int) -> None:
        """Record on `entry` the session a confirm wrote, so a repeat confirm returns the same id.

        Takes the entry `get` returned, not the ticket: a tombstone dropped since then cannot make this raise.
        """
        with self._lock:
            entry.session_id = session_id

    def _expire(self, now: float) -> None:
        # Caller holds the lock. A pending or ready ticket past its TTL is cleared and becomes a tombstone.
        for entry in self._entries.values():
            if (
                entry.state in (PREVIEW_PENDING, PREVIEW_READY)
                and entry.expires_at is not None
                and now >= entry.expires_at
            ):
                entry.state = PREVIEW_EXPIRED
                entry.preview = None

    def _drop_tombstone(self) -> bool:
        # Caller holds the lock. Frees the oldest expired ticket; False when none is expired.
        for ticket, entry in self._entries.items():
            if entry.state == PREVIEW_EXPIRED:
                del self._entries[ticket]
                return True
        return False


def store_from_config(cfg: Config) -> PreviewStore:
    """A store sized from [exam_mode] preview_max_items and preview_ttl_seconds."""
    return PreviewStore(
        max_items=int(cfg.get("exam_mode", "preview_max_items")),
        ttl_seconds=float(cfg.get("exam_mode", "preview_ttl_seconds")),
    )


def _text(value: object, field: str, limit: int | None, *, required: bool) -> str:
    """A string within `limit` characters; `limit` None means no cap."""
    if not isinstance(value, str):
        raise ImportFileError(f"{field} must be a string")
    if required and not value.strip():
        raise ImportFileError(f"{field} must not be empty")
    if limit is not None and len(value) > limit:
        raise ImportFileError(f"{field} over {limit} characters")
    return value


def validate_output(raw: object, cfg: Config) -> dict[str, Any]:
    """Check the worker output `{title, questions: [{question, choices, answer, picked, correct}]}`.

    `picked` is optional (missing or null means ""). `correct` must be a boolean but is overwritten
    by the answer check: true only when answer and picked match. The title is shortened to
    `max_name_chars`; the answer keeps its full text and is shortened only where it names a concept.
    Returns the checked copy: each question gets its `position` (0-based index), and `name_limit`
    carries the name cap for build_preview. Raises ImportFileError.
    """
    if not isinstance(raw, dict):
        raise ImportFileError("output must be an object")
    max_name = int(cfg.get("exam_mode", "max_name_chars"))
    max_question = int(cfg.get("exam_mode", "max_question_chars"))
    max_questions = int(cfg.get("exam_mode", "max_import_questions"))
    max_choices = int(cfg.get("exam_mode", "max_choices_per_question"))
    raw_title = raw.get("title")
    title = short_name(
        _text("" if raw_title is None else raw_title, "title", None, required=False), max_name
    )
    raw_questions = raw.get("questions")
    if not isinstance(raw_questions, list) or not raw_questions:
        raise ImportFileError("questions must be a non-empty list")
    if len(raw_questions) > max_questions:
        raise ImportFileError(f"more than {max_questions} questions")
    questions: list[dict[str, Any]] = []
    for position, item in enumerate(raw_questions):
        if not isinstance(item, dict):
            raise ImportFileError("each question must be an object")
        choices = item.get("choices")
        if not isinstance(choices, list) or len(choices) > max_choices:
            raise ImportFileError(f"choices must be a list of at most {max_choices}")
        if not isinstance(item.get("correct"), bool):
            raise ImportFileError("correct must be a boolean")
        raw_picked = item.get("picked")
        checked_question: dict[str, Any] = {
            "position": position,
            "question": _text(item.get("question"), "question", max_question, required=True),
            "choices": [_text(choice, "choice", max_question, required=True) for choice in choices],
            "answer": _text(item.get("answer"), "answer", max_question, required=False).strip(),
            "picked": _text(
                "" if raw_picked is None else raw_picked, "picked", max_question, required=False
            ).strip(),
        }
        # The file's own correct flag is only checked for type; the answer decides.
        checked_question["correct"] = question_outcome(checked_question) == RIGHT_OUTCOME
        questions.append(checked_question)
    return {"title": title, "name_limit": max_name, "questions": questions}


def question_outcome(item: dict[str, Any]) -> str:
    """Give a checked question its outcome from its answer and picked text.

    Right when both are set and equal ignoring case; unsure when either is empty; else wrong.
    """
    if not item["answer"] or not item["picked"]:
        return UNSURE
    if item["answer"].casefold() == item["picked"].casefold():
        return RIGHT_OUTCOME
    return OUTCOME_WRONG


def build_preview(
    conn: psycopg.Connection[Any], user_id: int, checked: dict[str, Any]
) -> dict[str, Any]:
    """Add each question's matched concept ids and proposed new names. Read-only: no row is written.

    The title is matched as the topic and each answer as the one concept, with the same matcher the
    analysis route uses: `match_analysis`.
    """
    questions: list[dict[str, Any]] = []
    for item in checked["questions"]:
        concept = short_name(item["answer"], checked["name_limit"]) if item["answer"] else ""
        parsed: Analysis = {
            "topic": checked["title"] or None,
            "concepts": [concept] if concept else [],
            "outcome": question_outcome(item),
        }
        found = match_analysis(conn, user_id, parsed)
        questions.append(
            {
                **item,
                "topic_id": found.topic_id,
                "proposed_topic": found.proposed_topic,
                "concept_ids": list(found.concept_ids),
                "proposed_names": list(found.proposed_names),
            }
        )
    return {"title": checked["title"], "questions": questions}


def complete_import(
    conn: psycopg.Connection[Any],
    store: PreviewStore,
    cfg: Config,
    ticket: int,
    user_id: int,
    raw: object,
    now: float,
) -> dict[str, Any]:
    """Validate the worker output for `ticket`, match it, and make it the ready preview. Returns the preview.

    Raises ImportFileError when the output is not valid; the ticket then stays pending.
    """
    preview = build_preview(conn, user_id, validate_output(raw, cfg))
    if not store.complete(ticket, preview, now):
        raise ImportFileError("ticket is not pending")
    return preview


def confirm_preview(
    conn: psycopg.Connection[Any],
    user_id: int,
    preview: dict[str, Any],
    positions: list[int],
    now: datetime,
) -> int:
    """Write a finished session holding the kept questions, analysed from the preview. Returns its id.

    Refuses with SessionOpenError when the user already has an open exam session. Only the kept
    positions get a signal row; each carries the matched concept ids and proposed names from the preview.
    """
    if open_session_id(conn, user_id) is not None:
        raise SessionOpenError("an exam session is open")
    session_id = open_session(conn, user_id, IMPORT_SITE_HOST, now)
    for position in positions:
        item = preview["questions"][position]
        insert_signal(conn, session_id, position, STATUS_PENDING)
        mark_signal(
            conn,
            session_id=session_id,
            position=position,
            status=ANALYSED,
            topic_id=item["topic_id"],
            proposed_topic=item["proposed_topic"],
            concept_ids=item["concept_ids"],
            proposed_names=item["proposed_names"],
            outcome=question_outcome(item),
            analysed_at=now,
        )
    # The user's confirm ends it: the schema allows only the button and idle end reasons.
    end_session(conn, session_id, now, END_REASON_BUTTON)
    return session_id
