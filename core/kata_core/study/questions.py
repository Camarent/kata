"""Question type choice (L12) and the rewrite cache for a point's question.

`choose_type` is pure. `question_for` reads the stored question, a cached rewrite, or queues a
rewrite ask. `apply_reply` stores the rewrite a `study.ask` job returned. A public point's cache
row has no owner; a private point's row carries its owner.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal

import psycopg

from kata_core.study.asks import REWRITE, STUDY_QUICK, Ask, queue_ask
from kata_core.study.lines import ParsedLine
from kata_core.study.prompts import REWRITE_PROMPT_VERSION, build_rewrite_prompt

RECALL = "recall"
RETEST_FALLBACK = "why"
QTYPES = ("recall", "why", "apply", "compare", "explain", "project")
QUESTION_KIND = "QUESTION"
# Recent recall attempts read for the choice, and how many of them must be correct.
RECENT_WINDOW = 3
CORRECT_NEEDED = 2
CORRECT = "correct"

ChoiceReason = Literal["recall_default", "recall_mastered", "retest_other_type", "retest_fallback"]


@dataclass(frozen=True, slots=True)
class TypeChoice:
    """The question type to ask and why it was chosen."""

    qtype: str
    reason: ChoiceReason


@dataclass(frozen=True, slots=True)
class StoredQuestion:
    """The point's own question text, asked in its stored type."""

    text: str


@dataclass(frozen=True, slots=True)
class CachedRewrite:
    """A rewrite of the question in the requested type, read from the cache."""

    text: str


@dataclass(frozen=True, slots=True)
class RewriteQueued:
    """No text yet: a rewrite ask was queued under `job_id`."""

    job_id: int


QuestionResult = StoredQuestion | CachedRewrite | RewriteQueued


def choose_type(
    stored_qtype: str,
    recent_recall_verdicts: Sequence[str],
    failed_qtype: str | None = None,
) -> TypeChoice:
    """Pick the question type from recall and the stored type (L12).

    `recent_recall_verdicts` are the verdicts of recall attempts, oldest first. The stored type
    wins over recall when at least CORRECT_NEEDED of the last RECENT_WINDOW are correct. With
    `failed_qtype` set (a retest), the choice must differ from it: the other candidate is used,
    else RETEST_FALLBACK.
    """
    recent = recent_recall_verdicts[-RECENT_WINDOW:]
    correct = sum(1 for verdict in recent if verdict == CORRECT)
    qtype: str
    reason: ChoiceReason
    if stored_qtype != RECALL and correct >= CORRECT_NEEDED:
        qtype, reason = stored_qtype, "recall_mastered"
    else:
        qtype, reason = RECALL, "recall_default"
    if failed_qtype is None or qtype != failed_qtype:
        return TypeChoice(qtype=qtype, reason=reason)
    other = stored_qtype if qtype == RECALL else RECALL
    if other != failed_qtype:
        return TypeChoice(qtype=other, reason="retest_other_type")
    return TypeChoice(qtype=RETEST_FALLBACK, reason="retest_fallback")


def question_for(
    conn: psycopg.Connection[Any], user_id: int, point_id: int, qtype: str
) -> QuestionResult:
    """Return the question for `point_id` in `qtype`: stored text, cached rewrite, or queued ask.

    Raises ValueError when the point is missing or private to another user, or `qtype` is not one
    of QTYPES. A cache row for another prompt version is a miss.
    """
    if qtype not in QTYPES:
        raise ValueError(f"question type {qtype!r} is not one of {QTYPES}")
    row = conn.execute(
        "SELECT question, qtype, owner_user_id FROM kg_points WHERE id = %s", (point_id,)
    ).fetchone()
    if row is None or (row[2] is not None and row[2] != user_id):
        raise ValueError(f"study point {point_id} is not visible to user {user_id}")
    stored_text, stored_qtype = row[0], row[1]
    if qtype == stored_qtype:
        return StoredQuestion(text=stored_text)
    cached = conn.execute(
        "SELECT text FROM study_question_cache WHERE point_id = %s AND qtype = %s "
        "AND prompt_version = %s AND (owner_user_id IS NULL OR owner_user_id = %s) "
        "ORDER BY id LIMIT 1",
        (point_id, qtype, REWRITE_PROMPT_VERSION, user_id),
    ).fetchone()
    if cached is not None:
        return CachedRewrite(text=cached[0])
    job_id = queue_ask(
        conn,
        user_id,
        task_class=STUDY_QUICK,
        purpose=REWRITE,
        prompt=build_rewrite_prompt(stored_text),
        ref_ids={"point": point_id, "qtype": QTYPES.index(qtype)},
    )
    return RewriteQueued(job_id=job_id)


def apply_reply(conn: psycopg.Connection[Any], ask: Ask, lines: tuple[ParsedLine, ...]) -> None:
    """Store the first usable QUESTION line of a rewrite reply in `study_question_cache`.

    The line is `QUESTION|<question text>|<short answer>`; only the question text is stored, as
    the cache has no answer column. A line with an empty question is dropped. Owner is NULL for
    a public point and the point's owner otherwise.
    """
    point_id = ask.ref_ids["point"]
    qtype = QTYPES[ask.ref_ids["qtype"]]
    for line in lines:
        if line.kind != QUESTION_KIND:
            continue
        text = line.fields[0]
        if not text:
            continue
        conn.execute(
            "INSERT INTO study_question_cache "
            "(point_id, qtype, owner_user_id, text, prompt_version) "
            "SELECT %s, %s, owner_user_id, %s, %s FROM kg_points WHERE id = %s",
            (point_id, qtype, text, REWRITE_PROMPT_VERSION, point_id),
        )
        return
