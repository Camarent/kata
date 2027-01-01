"""Tutor check grade (task-4): grade the learner answer to a tutor check question and record it.

`queue_check_grade` queues a TUTOR ask of purpose CHECK_GRADE for one tutor_check turn and the
typed answer. The prompt is the grade prompt: the check question, the tutor reply of the same ask
as reference, and the answer. `apply_reply` is the purpose target: the first GRADE line with a
known verdict is recorded through `record_answer` on the check concept, and one kata turn linked to
the grade ask states the verdict and reason. A reply with no GRADE line, or an unlisted verdict,
writes nothing.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

import psycopg

from kata_core.jobs.queue import get_job
from kata_core.storage.learning_record import DEFAULT_CONFIDENCE, LEARNING_STATE
from kata_core.study.answers import record_answer
from kata_core.study.assistant_reply import CHECK_REF_KIND, CONVERSATION_KEY, ROLE_KATA
from kata_core.study.asks import CHECK_GRADE, TUTOR, Ask, queue_ask
from kata_core.study.attempts import NewAttempt
from kata_core.study.grading import GRADER_MODEL, STUDY_QUIZ_EVIDENCE_KIND, VERDICT_BY_WORD
from kata_core.study.lines import ParsedLine
from kata_core.study.prompts import GRADE_PROMPT_VERSION, build_grade_prompt
from kata_core.study.quizzes import QUIZ_MODE, RECALL
from kata_core.study.scheduler import Verdict

GRADE_KIND = "GRADE"
# The check turn's id, in the ask's ref_ids; the conversation key is the assistant's.
CHECK_KEY = "check"
# The basis of a study quiz answer, the same value the quiz stores.
CHECK_BASIS = "quiz"


def queue_check_grade(
    conn: psycopg.Connection[Any], user_id: int, check_turn_id: int, answer: str
) -> int:
    """Queue the grade ask for `answer` to the tutor check turn `check_turn_id`; return the job id.

    The reference is the REPLY turn stored by the same assistant ask. Raises LookupError when the
    turn is not a tutor check turn of one of `user_id`'s conversations; nothing is queued then.
    """
    row = conn.execute(
        "SELECT t.conversation_id, t.text, t.ask_id FROM study_turns t "
        "JOIN study_conversations c ON c.id = t.conversation_id "
        "WHERE t.id = %s AND c.user_id = %s AND t.ref_kind = %s",
        (check_turn_id, user_id, CHECK_REF_KIND),
    ).fetchone()
    if row is None:
        raise LookupError(f"tutor check turn {check_turn_id} not found for user {user_id}")
    conversation_id, question, ask_id = int(row[0]), str(row[1]), row[2]
    prompt = build_grade_prompt(question, _tutor_reply(conn, ask_id), answer)
    return queue_ask(
        conn,
        user_id,
        TUTOR,
        CHECK_GRADE,
        prompt,
        {CONVERSATION_KEY: conversation_id, CHECK_KEY: check_turn_id},
        answer=answer,
    )


def _tutor_reply(conn: psycopg.Connection[Any], ask_id: Any) -> str:
    """The REPLY text stored by the assistant ask `ask_id`; "" when there is none."""
    if ask_id is None:
        return ""
    row = conn.execute(
        "SELECT text FROM study_turns WHERE ask_id = %s AND role = %s AND ref_kind IS NULL "
        "ORDER BY id LIMIT 1",
        (int(ask_id), ROLE_KATA),
    ).fetchone()
    return "" if row is None else str(row[0])


def apply_reply(
    conn: psycopg.Connection[Any], ask: Ask, parsed_lines: Sequence[ParsedLine]
) -> None:
    """Record the first GRADE line of a check grade ask as an answer on the check concept.

    The verdict word maps through VERDICT_BY_WORD; an unknown word or no GRADE line writes nothing.
    The answer is recorded like a study quiz answer (mode and qtype of the quiz, grader "model",
    state learning), so only a correct verdict moves a New concept, and a wrong verdict on a Known
    concept opens a lower question. One kata turn linked to the ask states the verdict and reason;
    it says kata will ask before lowering when a lower question was opened.
    Raises ValueError when `ask` is not a check grade ask or its check turn is gone.
    """
    if ask.purpose != CHECK_GRADE:
        raise ValueError(f"ask {ask.job_id}: purpose {ask.purpose!r} is not {CHECK_GRADE!r}")
    graded = _first_grade(parsed_lines)
    if graded is None:
        return
    verdict, reason = graded
    concept_id, question = _check_turn(conn, ask)
    recorded = record_answer(
        conn,
        NewAttempt(
            user_id=ask.user_id,
            concept_id=concept_id,
            mode=QUIZ_MODE,
            qtype=RECALL,
            verdict=verdict,
            grader=GRADER_MODEL,
            at=datetime.now(UTC),
            asked=question,
            answer=ask.answer,
            wrong_detail=reason,
            prompt_version=GRADE_PROMPT_VERSION,
        ),
        STUDY_QUIZ_EVIDENCE_KIND,
        state=LEARNING_STATE,
        confidence=DEFAULT_CONFIDENCE,
        basis=CHECK_BASIS,
    )
    _store_verdict_turn(conn, ask, verdict, reason, lowers=recorded.question_id is not None)


def _first_grade(lines: Sequence[ParsedLine]) -> tuple[Verdict, str] | None:
    """The verdict and reason of the first GRADE line with a known verdict word, else None."""
    grade_line = next((line for line in lines if line.kind == GRADE_KIND), None)
    if grade_line is None:
        return None
    verdict = VERDICT_BY_WORD.get(grade_line.fields[0])
    return None if verdict is None else (verdict, grade_line.fields[1])


def _check_turn(conn: psycopg.Connection[Any], ask: Ask) -> tuple[int, str]:
    """(concept id, check question) of the check turn the ask names.

    Raises ValueError when the grade job or the check turn is missing.
    """
    job = get_job(conn, ask.job_id, ask.user_id)
    if job is None:
        raise ValueError(f"check grade job {ask.job_id} not found for user {ask.user_id}")
    check_turn_id = ask.ref_ids.get(CHECK_KEY)
    row = None
    if check_turn_id is not None:
        row = conn.execute(
            "SELECT ref_id, text FROM study_turns WHERE id = %s AND ref_kind = %s",
            (check_turn_id, CHECK_REF_KIND),
        ).fetchone()
    if row is None:
        raise ValueError(f"check grade ask {ask.job_id}: tutor check turn is missing")
    return int(row[0]), str(row[1])


def _store_verdict_turn(
    conn: psycopg.Connection[Any], ask: Ask, verdict: Verdict, reason: str, *, lowers: bool
) -> None:
    """Store one kata turn linked to the grade ask with the verdict, the reason and, when a lower
    question was opened, the notice that kata will ask before lowering the concept."""
    text = f"Your answer is {verdict}: {reason}"
    if lowers:
        text += " Kata will ask you one more question before lowering this concept."
    conn.execute(
        "INSERT INTO study_turns (conversation_id, role, text, selection, ask_id, ref_kind, ref_id) "
        "VALUES (%s, %s, %s, '', %s, NULL, NULL)",
        (ask.ref_ids[CONVERSATION_KEY], ROLE_KATA, text, ask.job_id),
    )
