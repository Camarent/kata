"""Assistant conversations: one per mode, with user and kata turns, and the mode buttons.

A conversation belongs to one user. Every read and write checks that owner, and another user's id
answers as missing. Calibration runs are study_conversations rows of mode `calibrate` owned by the
calibration routes, so this store never reads or writes them. A mode button creates the study
object it names; the kata turn records that object by ref kind and ref id.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from kata_core.graph import identity
from kata_core.jobs.queue import get_job
from kata_core.study.asks import CHECK_GRADE, STUDY_ASK_KIND, ask_from_job, read_ask
from kata_core.study.calibration import (
    RUN_MODE,
    chain_for,
    create_run,
    load_requires,
    start_probe,
)
from kata_core.study.daily_session import daily_items
from kata_core.study.explain_back import queue_explain_back
from kata_core.study.assistant_reply import CHECK_REF_KIND, ROLE_KATA, queue_reply
from kata_core.study.quizzes import create_quiz
from kata_core.study.reports import ReportTargetNotFound, create_report
from kata_core.study.tutor_check import CHECK_KEY, queue_check_grade

ROLE_USER = "user"
PAGE_TITLE_KEY = "page_title"
CONVERSATION_IS_ASSISTANT_SQL = f"mode <> '{RUN_MODE}'"


class ConversationNotFound(LookupError):
    """No assistant conversation with this id for the caller."""


class ButtonTargetMissing(LookupError):
    """The concept a mode button names does not exist or is not visible to the caller."""


class CheckTurnNotFound(LookupError):
    """No tutor check turn with this id in the conversation for the caller."""


class CheckAlreadyAnswered(RuntimeError):
    """The check turn already has an answer that is pending or graded."""


@dataclass(frozen=True, slots=True)
class AssistantLimits:
    """The study config values the assistant uses; the route reads them and passes them in."""

    selection_max_chars: int
    calibration_max_questions: int
    calibration_minutes: int
    history_turns: int


@dataclass(frozen=True, slots=True)
class TurnInput:
    text: str
    selection: str
    page_url: str
    button: str | None
    concept_id: int | None
    # The text around the selection: quoted in the tutor prompt only, never stored.
    paragraph: str = ""
    # The tutor check turn this text answers; the text is then graded, not sent as a question.
    check_turn_id: int | None = None


@dataclass(frozen=True, slots=True)
class Turn:
    id: int
    role: str
    text: str
    selection: str
    ask_id: int | None
    ref_kind: str | None
    ref_id: int | None


@dataclass(frozen=True, slots=True)
class Conversation:
    id: int
    mode: str
    page_url: str
    page_title: str
    turns: tuple[Turn, ...]


ButtonHandler = Callable[
    [psycopg.Connection[Any], int, TurnInput, datetime, AssistantLimits], tuple[str, int | None]
]


def _explain_back(
    conn: psycopg.Connection[Any],
    user_id: int,
    turn: TurnInput,
    now: datetime,
    limits: AssistantLimits,
) -> tuple[str, int | None]:
    concept_id = _required_concept(turn)
    try:
        ask_id = queue_explain_back(conn, user_id, concept_id, turn.text)
    except LookupError as err:
        raise ButtonTargetMissing(f"no visible concept with id {concept_id}") from err
    return "explain_back", ask_id


def _quiz(
    conn: psycopg.Connection[Any],
    user_id: int,
    turn: TurnInput,
    now: datetime,
    limits: AssistantLimits,
) -> tuple[str, int | None]:
    return "quiz", create_quiz(conn, user_id, now).id


def _calibrate(
    conn: psycopg.Connection[Any],
    user_id: int,
    turn: TurnInput,
    now: datetime,
    limits: AssistantLimits,
) -> tuple[str, int | None]:
    concept_id = _required_concept(turn)
    if not identity.concept_exists(conn, user_id, concept_id):
        raise ButtonTargetMissing(f"no concept with id {concept_id}")
    canonical = identity.canonical_id(conn, user_id, concept_id)
    chain = chain_for(canonical, load_requires(conn, user_id, canonical))
    state = start_probe(
        user_id=user_id,
        chain=chain,
        max_questions=limits.calibration_max_questions,
        max_minutes=limits.calibration_minutes,
        started_at=now,
    )
    return "calibration", create_run(conn, state)


def _daily(
    conn: psycopg.Connection[Any],
    user_id: int,
    turn: TurnInput,
    now: datetime,
    limits: AssistantLimits,
) -> tuple[str, int | None]:
    # The daily session is a day's plan, not a stored row: the ref id stays empty.
    daily_items(conn, user_id, now)
    return "daily", None


def _report(
    conn: psycopg.Connection[Any],
    user_id: int,
    turn: TurnInput,
    now: datetime,
    limits: AssistantLimits,
) -> tuple[str, int | None]:
    concept_id = _required_concept(turn)
    try:
        report = create_report(conn, user_id, "concept", concept_id, turn.text)
    except ReportTargetNotFound as err:
        raise ButtonTargetMissing(f"no concept with id {concept_id}") from err
    return "report", report.id


def _required_concept(turn: TurnInput) -> int:
    if turn.concept_id is None:
        raise ValueError(f"the {turn.button} button needs a concept_id")
    return turn.concept_id


# One entry per button: adding a button is adding a row here.
BUTTONS: dict[str, ButtonHandler] = {
    "explain_back": _explain_back,
    "quiz": _quiz,
    "calibrate": _calibrate,
    "daily": _daily,
    "report": _report,
}


def start_conversation(
    conn: psycopg.Connection[Any],
    user_id: int,
    mode: str,
    page_url: str,
    page_title: str,
) -> int:
    """Open a conversation for `mode` on the page; return its id."""
    state = json.dumps({PAGE_TITLE_KEY: page_title})
    row = conn.execute(
        "INSERT INTO study_conversations (user_id, mode, state, page_url) "
        "VALUES (%s, %s, %s, %s) RETURNING id",
        (user_id, mode, state, page_url),
    ).fetchone()
    if row is None:
        raise RuntimeError("INSERT INTO study_conversations returned no id")
    return int(row[0])


def post_turn(
    conn: psycopg.Connection[Any],
    user_id: int,
    conversation_id: int,
    turn: TurnInput,
    now: datetime,
    limits: AssistantLimits,
) -> None:
    """Store the user turn; a button turn also runs its target and stores the kata turn.

    A free-text turn (no button, text given) queues a tutor ask; the user turn carries its ask id
    and the kata turn follows when the reply is applied. A turn with `check_turn_id` answers that
    tutor check turn: it queues the grade ask and stores no tutor reply ask.
    """
    owned = _owned(conn, user_id, conversation_id, for_update=True)
    selection = turn.selection[: limits.selection_max_chars]
    paragraph = turn.paragraph[: limits.selection_max_chars]
    if turn.page_url:
        conn.execute(
            "UPDATE study_conversations SET page_url = %s, updated_at = now() WHERE id = %s",
            (turn.page_url, conversation_id),
        )
    check_turn_id = turn.check_turn_id
    if check_turn_id is not None:
        _answer_check(conn, user_id, conversation_id, check_turn_id, turn, selection)
        return
    ask_id = None
    if turn.button is None and turn.text:
        ask_id = _queue_free_text(
            conn, user_id, conversation_id, owned, selection, paragraph, turn, limits
        )
    _insert_turn(conn, conversation_id, ROLE_USER, turn.text, selection, None, None, ask_id)
    if turn.button is None:
        return
    handler = BUTTONS[turn.button]
    ref_kind, ref_id = handler(conn, user_id, turn, now, limits)
    _insert_turn(conn, conversation_id, ROLE_KATA, "", "", ref_kind, ref_id)


def _answer_check(
    conn: psycopg.Connection[Any],
    user_id: int,
    conversation_id: int,
    check_turn_id: int,
    turn: TurnInput,
    selection: str,
) -> None:
    """Queue the grade of `turn.text` for the check turn and store the user turn with its ask id.

    Raises ValueError for a button or blank text, CheckTurnNotFound when the turn is not a tutor
    check turn of this conversation, CheckAlreadyAnswered while an answer is pending or graded.
    """
    if turn.button is not None or not turn.text.strip():
        raise ValueError("an answer to a check needs text and no button")
    found = conn.execute(
        "SELECT 1 FROM study_turns WHERE id = %s AND conversation_id = %s AND ref_kind = %s",
        (check_turn_id, conversation_id, CHECK_REF_KIND),
    ).fetchone()
    if found is None:
        raise CheckTurnNotFound(f"no tutor check turn with id {check_turn_id} in this conversation")
    if _check_answered(conn, user_id, conversation_id, check_turn_id):
        raise CheckAlreadyAnswered(f"check turn {check_turn_id} already has an answer")
    ask_id = queue_check_grade(conn, user_id, check_turn_id, turn.text)
    _insert_turn(conn, conversation_id, ROLE_USER, turn.text, selection, None, None, ask_id)


def _check_answered(
    conn: psycopg.Connection[Any], user_id: int, conversation_id: int, check_turn_id: int
) -> bool:
    """True when a grade ask for the check turn is pending, or its verdict turn is stored.

    A failed grade ask, or a reply that gave no verdict, leaves the check open for a new answer.
    """
    rows = conn.execute(
        "SELECT ask_id FROM study_turns WHERE conversation_id = %s AND role = %s "
        "AND ask_id IS NOT NULL ORDER BY id",
        (conversation_id, ROLE_USER),
    ).fetchall()
    for row in rows:
        job = get_job(conn, int(row[0]), user_id)
        if job is None or job.kind != STUDY_ASK_KIND:
            continue
        ask = ask_from_job(job)
        if ask.purpose != CHECK_GRADE or ask.ref_ids.get(CHECK_KEY) != check_turn_id:
            continue
        state = read_ask(conn, ask.job_id, user_id)
        if state is not None and state.status == "pending":
            return True
        verdict = conn.execute(
            "SELECT 1 FROM study_turns WHERE ask_id = %s AND role = %s AND ref_kind IS NULL LIMIT 1",
            (ask.job_id, ROLE_KATA),
        ).fetchone()
        if verdict is not None:
            return True
    return False


def _queue_free_text(
    conn: psycopg.Connection[Any],
    user_id: int,
    conversation_id: int,
    owned: tuple[Any, ...],
    selection: str,
    paragraph: str,
    turn: TurnInput,
    limits: AssistantLimits,
) -> int:
    try:
        return queue_reply(
            conn,
            user_id,
            conversation_id,
            _page_title(owned[3]),
            turn.text,
            selection,
            turn.concept_id,
            limits.history_turns,
            paragraph=paragraph,
        )
    except LookupError as err:
        raise ButtonTargetMissing(f"no visible concept with id {turn.concept_id}") from err


def get_conversation(
    conn: psycopg.Connection[Any], user_id: int, conversation_id: int
) -> Conversation:
    """One conversation of the caller with its turns in order."""
    row = _owned(conn, user_id, conversation_id, for_update=False)
    rows = conn.execute(
        "SELECT id, role, text, selection, ask_id, ref_kind, ref_id FROM study_turns "
        "WHERE conversation_id = %s ORDER BY id",
        (conversation_id,),
    ).fetchall()
    turns = tuple(
        Turn(
            id=int(r[0]),
            role=str(r[1]),
            text=str(r[2]),
            selection=str(r[3]),
            ask_id=None if r[4] is None else int(r[4]),
            ref_kind=r[5],
            ref_id=None if r[6] is None else int(r[6]),
        )
        for r in rows
    )
    return Conversation(
        id=int(row[0]),
        mode=str(row[1]),
        page_url=str(row[2]),
        page_title=_page_title(row[3]),
        turns=turns,
    )


def _owned(
    conn: psycopg.Connection[Any], user_id: int, conversation_id: int, *, for_update: bool
) -> tuple[Any, ...]:
    lock = " FOR UPDATE" if for_update else ""
    row = conn.execute(
        "SELECT id, mode, page_url, state FROM study_conversations "
        f"WHERE id = %s AND user_id = %s AND {CONVERSATION_IS_ASSISTANT_SQL}{lock}",
        (conversation_id, user_id),
    ).fetchone()
    if row is None:
        raise ConversationNotFound(f"no conversation with id {conversation_id}")
    return tuple(row)


def _page_title(state: str) -> str:
    data = json.loads(state or "{}")
    title = data.get(PAGE_TITLE_KEY, "")
    return str(title)


def _insert_turn(
    conn: psycopg.Connection[Any],
    conversation_id: int,
    role: str,
    text: str,
    selection: str,
    ref_kind: str | None,
    ref_id: int | None,
    ask_id: int | None = None,
) -> None:
    conn.execute(
        "INSERT INTO study_turns (conversation_id, role, text, selection, ref_kind, ref_id, ask_id) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s)",
        (conversation_id, role, text, selection, ref_kind, ref_id, ask_id),
    )
