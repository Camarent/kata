"""Answer one check question of a path lesson: the lesson's answer row and its evidence, in one transaction.

`answer_check` stores the answer in `course_lesson_answer`, scores the concept with
`apply_evidence_delta`, and writes the evidence through `record_answer`. A right answer raises the
concept to Known when the score says known and no mark of the person holds, else to Learning. A wrong
answer never lowers a state; on a Known concept it opens the lower question. The same question with
the same choice answers the same again and writes nothing; another choice raises `AlreadyAnswered`.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import psycopg

from kata_core.config import Config
from kata_core.knowledge.store import EvidenceDelta, apply_evidence_delta
from kata_core.storage.concepts import COURSE_BASIS, COURSE_KIND, concept_visible
from kata_core.storage.concept_merges import effective_state
from kata_core.storage.learning_record import (
    KNOWN_STATE,
    LEARNING_STATE,
    NEW_STATE,
    TRAINER_SOURCE,
    lock_user,
)
from kata_core.study.answers import CORRECT_VERDICT, WRONG_VERDICT, record_answer
from kata_core.study.attempts import NewAttempt
from kata_core.trainer.lesson_store import Lesson, list_lessons
from kata_core.trainer.mastery_rules import mastery_rules
from kata_core.trainer.progress import COURSE_GRADER, COURSE_ITEM_QTYPE, COURSE_MODE


class LessonNotReady(Exception):
    """The lesson has no content yet, so it has no check question to answer."""


class QuestionOutOfRange(ValueError):
    """The question index or the choice is not one of the lesson's check questions."""


class AlreadyAnswered(Exception):
    """The question was answered with another choice: the first answer stands."""


@dataclass(frozen=True)
class CheckResult:
    """The answer checked: whether the choice is right, the right index, and the concept's state."""

    correct: bool
    right_index: int
    state: str


def _lesson(conn: psycopg.Connection[Any], user_id: int, course_id: int, lesson_id: int) -> Lesson:
    lesson = next(
        (item for item in list_lessons(conn, user_id, course_id) or [] if item.id == lesson_id),
        None,
    )
    if lesson is None:
        raise LookupError(f"lesson {lesson_id} of course {course_id} not found")
    return lesson


def _right_state(delta: EvidenceDelta) -> str:
    """Known when the score says known and no mark of the person holds; else Learning."""
    if delta.state == KNOWN_STATE and not delta.held:
        return KNOWN_STATE
    return LEARNING_STATE


def _concept_state(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str:
    return effective_state(conn, user_id, concept_id) or NEW_STATE


def answer_check(
    conn: psycopg.Connection[Any],
    user_id: int,
    course_id: int,
    lesson_id: int,
    question_index: int,
    choice: int,
    cfg: Config,
) -> CheckResult:
    """Check `choice` for check question `question_index` of a lesson and record it.

    Raises LookupError when the lesson is not a lesson of the course of `user_id`, LessonNotReady
    when it has no content, QuestionOutOfRange for an index or a choice outside the lesson, and
    AlreadyAnswered when the question was answered with another choice. Nothing is written on a raise.
    """
    with conn.transaction():
        lock_user(conn, user_id)
        lesson = _lesson(conn, user_id, course_id, lesson_id)
        if lesson.content is None:
            raise LessonNotReady(f"lesson {lesson_id} has no content yet")
        items: list[dict[str, Any]] = lesson.content.get("check") or []
        if not 0 <= question_index < len(items):
            raise QuestionOutOfRange(f"question {question_index} is not a question of the lesson")
        item = items[question_index]
        choices = [str(text) for text in item["choices"]]
        if not 0 <= choice < len(choices):
            raise QuestionOutOfRange(f"choice {choice} is not one of the question's choices")
        concept_id = int(item["concept_id"])
        right_index = int(item["answer_index"])
        prior = next((a for a in lesson.answers if a.question_index == question_index), None)
        if prior is not None:
            if prior.choice != choice:
                raise AlreadyAnswered(f"question {question_index} is already answered")
            return CheckResult(
                correct=prior.correct,
                right_index=right_index,
                state=_concept_state(conn, user_id, concept_id),
            )
        correct = choice == right_index
        now = datetime.now(UTC)
        conn.execute(
            "INSERT INTO course_lesson_answer (lesson_id, question_index, choice, correct) "
            "VALUES (%s, %s, %s, %s)",
            (lesson_id, question_index, choice, correct),
        )
        if not concept_visible(conn, user_id, concept_id):
            # Deleted since planning: the answer counts, no evidence is written for the concept.
            return CheckResult(correct=correct, right_index=right_index, state=NEW_STATE)
        delta = apply_evidence_delta(
            conn,
            user_id,
            concept_id,
            1 if correct else 0,
            0 if correct else 1,
            at=now,
            **mastery_rules(cfg),
        )
        recorded = record_answer(
            conn,
            NewAttempt(
                user_id=user_id,
                mode=COURSE_MODE,
                qtype=COURSE_ITEM_QTYPE,
                verdict=CORRECT_VERDICT if correct else WRONG_VERDICT,
                grader=COURSE_GRADER,
                at=now,
                concept_id=concept_id,
                asked=str(item["question"]),
                answer=choices[choice],
            ),
            COURSE_KIND,
            state=_right_state(delta),
            basis=COURSE_BASIS,
            asks_lower=True,
            source=TRAINER_SOURCE,
        )
    return CheckResult(correct=correct, right_index=right_index, state=recorded.state)
