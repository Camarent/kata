"""Quiz store (L14): a quiz of study points, one item per point, each answered once.

`create_quiz` plans the points with `plan_session` (due or new, eligible, not reported), picks each
item's question type with `choose_type` and reads its text with `question_for`. `answer_item` grades
one item through `grade_recall` and links the written attempt to the item. An item answered once
keeps its attempt; a second answer is refused. Every read and write is scoped to the owner of the quiz.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from kata_core.study.asks import GRADE, STUDY_ASK_KIND
from kata_core.study.connections import Edge, KnownState
from kata_core.study.grading import GradeResult, grade_recall
from kata_core.study.known import CONFIDENCE_RANK, known_for_user
from kata_core.study.profile import read_profile
from kata_core.study.questions import CachedRewrite, StoredQuestion, choose_type, question_for
from kata_core.study.scheduler import retrievability
from kata_core.study.session import CandidatePoint, plan_session

QUIZ_MODE = "quiz"
RECALL = "recall"
SECONDS_PER_DAY = 86400.0
PRIORITY_RANK = {"core": 0, "detail": 1}
REQUIRES_KIND = "requires"


class QuizError(Exception):
    """Base of the quiz store's refusals; the route maps each subclass to one status."""


class QuizNotFound(QuizError):
    """No quiz (or no item) with this id for the user. Another user's quiz is never found."""


class ItemAlreadyAnswered(QuizError):
    """The item already has an attempt; a second answer is refused."""


@dataclass(frozen=True, slots=True)
class QuizItem:
    """One point of a quiz, the question asked and the attempt that answered it, if any."""

    pos: int
    point_id: int
    qtype: str
    question_text: str
    attempt_id: int | None


@dataclass(frozen=True, slots=True)
class Quiz:
    """A quiz of the user: its id and items in study order."""

    id: int
    items: tuple[QuizItem, ...]


@dataclass(frozen=True, slots=True)
class PointText:
    question: str
    qtype: str


def create_quiz(conn: psycopg.Connection[Any], user_id: int, now: datetime) -> Quiz:
    """Plan and store a quiz for `user_id` at time `now` (timezone-aware UTC).

    The points come from `plan_session` with the user's profile and the open reports excluded.
    An item's question is the rewrite in the chosen type when cached, else the point's own
    question in its stored type (a rewrite ask is queued for the next quiz).
    Raises ValueError when `now` is naive.
    """
    if now.tzinfo is None:
        raise ValueError("quiz time must be timezone-aware")
    profile = read_profile(conn, user_id)
    candidates, texts = load_candidates(conn, user_id, now)
    planned = plan_session(
        user_id=str(user_id),
        candidates=candidates,
        requires=requires_edges(conn),
        known=known_states(conn, user_id),
        profile=profile,
        now=now,
    )
    with conn.transaction():
        inserted = conn.execute(
            "INSERT INTO study_quizzes (user_id, created_at) VALUES (%s, %s) RETURNING id",
            (user_id, now),
        ).fetchone()
        if inserted is None:
            raise RuntimeError("INSERT INTO study_quizzes returned no id")
        quiz_id = int(inserted[0])
        items = [
            _store_item(conn, user_id, quiz_id, pos, point, texts[int(point.point_id)])
            for pos, point in enumerate(planned)
        ]
    return Quiz(id=quiz_id, items=tuple(items))


def get_quiz(conn: psycopg.Connection[Any], user_id: int, quiz_id: int) -> Quiz:
    """Return the quiz `quiz_id` of `user_id`. Raises QuizNotFound when it is not theirs."""
    if _quiz_owner(conn, quiz_id) != user_id:
        raise QuizNotFound(f"quiz {quiz_id} not found")
    rows = conn.execute(
        "SELECT pos, point_id, qtype, question_text, attempt_id FROM study_quiz_items "
        "WHERE quiz_id = %s ORDER BY pos",
        (quiz_id,),
    ).fetchall()
    items = tuple(
        QuizItem(
            pos=int(pos),
            point_id=int(point_id),
            qtype=str(qtype),
            question_text=str(text),
            attempt_id=None if attempt_id is None else int(attempt_id),
        )
        for pos, point_id, qtype, text, attempt_id in rows
    )
    return Quiz(id=quiz_id, items=items)


def answer_item(
    conn: psycopg.Connection[Any],
    user_id: int,
    quiz_id: int,
    pos: int,
    answer: str,
    *,
    now: datetime,
    model: str = "",
) -> GradeResult:
    """Grade the answer to item `pos` of quiz `quiz_id` and link the attempt to the item.

    The item row is locked while it is graded, so two answers cannot both write an attempt.
    Raises QuizNotFound for a missing quiz, item or another user's quiz, and ItemAlreadyAnswered
    when the item already has an attempt. Model-path answers stay unlinked until the ask is read.
    """
    with conn.transaction():
        row = conn.execute(
            "SELECT i.point_id, i.attempt_id, q.created_at FROM study_quiz_items i "
            "JOIN study_quizzes q ON q.id = i.quiz_id "
            "WHERE i.quiz_id = %s AND i.pos = %s AND q.user_id = %s FOR UPDATE OF i",
            (quiz_id, pos, user_id),
        ).fetchone()
        if row is None:
            raise QuizNotFound(f"quiz {quiz_id} item {pos} not found")
        point_id, attempt_id, quiz_created = int(row[0]), row[1], row[2]
        if attempt_id is not None or _model_answer_on_record(conn, user_id, point_id, quiz_created):
            raise ItemAlreadyAnswered(f"quiz {quiz_id} item {pos} is already answered")
        result = grade_recall(conn, user_id, point_id, answer, at=now, mode=QUIZ_MODE, model=model)
        if result.attempt_id is not None:
            conn.execute(
                "UPDATE study_quiz_items SET attempt_id = %s WHERE quiz_id = %s AND pos = %s",
                (result.attempt_id, quiz_id, pos),
            )
    return result


def _model_answer_on_record(
    conn: psycopg.Connection[Any], user_id: int, point_id: int, quiz_created: datetime
) -> bool:
    """True when a quiz answer on this point went to the model path and is still open or written.

    A model answer links no attempt to its item until the ask is read, so the item is also
    checked against the grade asks in quiz mode still queued or leased for the point (a failed
    ask does not count) and against quiz-mode attempts written since the quiz was created.
    """
    row = conn.execute(
        "SELECT EXISTS (SELECT 1 FROM jobs WHERE user_id = %s AND kind = %s "
        "AND status IN ('queued', 'leased') "
        "AND payload::jsonb ->> 'purpose' = %s "
        "AND payload::jsonb ->> 'mode' = %s "
        "AND payload::jsonb -> 'ref_ids' ->> 'point' = %s) "
        "OR EXISTS (SELECT 1 FROM study_attempts WHERE user_id = %s AND point_id = %s "
        "AND mode = %s AND created_at >= %s)",
        (
            user_id,
            STUDY_ASK_KIND,
            GRADE,
            QUIZ_MODE,
            str(point_id),
            user_id,
            point_id,
            QUIZ_MODE,
            quiz_created,
        ),
    ).fetchone()
    return row is not None and bool(row[0])


def _quiz_owner(conn: psycopg.Connection[Any], quiz_id: int) -> int | None:
    row = conn.execute("SELECT user_id FROM study_quizzes WHERE id = %s", (quiz_id,)).fetchone()
    return None if row is None else int(row[0])


def _store_item(
    conn: psycopg.Connection[Any],
    user_id: int,
    quiz_id: int,
    pos: int,
    point: CandidatePoint,
    text: PointText,
) -> QuizItem:
    point_id = int(point.point_id)
    qtype, question_text = _item_question(conn, user_id, point_id, text)
    conn.execute(
        "INSERT INTO study_quiz_items (quiz_id, pos, point_id, qtype, question_text) "
        "VALUES (%s, %s, %s, %s, %s)",
        (quiz_id, pos, point_id, qtype, question_text),
    )
    return QuizItem(
        pos=pos, point_id=point_id, qtype=qtype, question_text=question_text, attempt_id=None
    )


def _item_question(
    conn: psycopg.Connection[Any], user_id: int, point_id: int, text: PointText
) -> tuple[str, str]:
    verdicts = _recent_recall_verdicts(conn, user_id, point_id)
    choice = choose_type(text.qtype, verdicts)
    result = question_for(conn, user_id, point_id, choice.qtype)
    if isinstance(result, StoredQuestion | CachedRewrite):
        return choice.qtype, result.text
    # A rewrite ask is queued: the point's own question stands until the rewrite is stored.
    return text.qtype, text.question


def _recent_recall_verdicts(
    conn: psycopg.Connection[Any], user_id: int, point_id: int
) -> list[str]:
    rows = conn.execute(
        "SELECT verdict FROM study_attempts "
        "WHERE user_id = %s AND point_id = %s AND qtype = %s ORDER BY created_at, id",
        (user_id, point_id, RECALL),
    ).fetchall()
    return [str(row[0]) for row in rows]


def load_candidates(
    conn: psycopg.Connection[Any], user_id: int, now: datetime
) -> tuple[list[CandidatePoint], dict[int, PointText]]:
    rows = conn.execute(
        "SELECT p.id, p.concept_id, p.priority, p.qtype, p.owner_user_id, "
        "p.merged_into IS NOT NULL, p.question, "
        "EXISTS (SELECT 1 FROM study_reports r WHERE "
        "((r.entity = 'point' AND r.entity_id = p.id) "
        "OR (r.entity = 'concept' AND r.entity_id = p.concept_id)) "
        "AND r.status IN ('open', 'accepted') AND r.user_id = %s), "
        "s.next_review, s.stability, s.last_seen "
        "FROM kg_points p LEFT JOIN study_point_state s "
        "ON s.point_id = p.id AND s.user_id = %s "
        "WHERE p.owner_user_id IS NULL OR p.owner_user_id = %s",
        (user_id, user_id, user_id),
    ).fetchall()
    candidates: list[CandidatePoint] = []
    texts: dict[int, PointText] = {}
    for (
        point_id,
        concept_id,
        priority,
        qtype,
        owner,
        merged,
        question,
        reported,
        next_review,
        stability,
        last_seen,
    ) in rows:
        texts[int(point_id)] = PointText(question=str(question), qtype=str(qtype))
        state_is_review = next_review is not None
        retention = (
            retrievability(float(stability), (now - last_seen).total_seconds() / SECONDS_PER_DAY)
            if state_is_review
            else 0.0
        )
        candidates.append(
            CandidatePoint(
                point_id=str(point_id),
                concept=str(concept_id),
                priority=PRIORITY_RANK[str(priority)],
                qtype=str(qtype),
                owner=None if owner is None else str(owner),
                merged=bool(merged),
                reported=bool(reported),
                state="review" if state_is_review else "new",
                next_review=next_review,
                retrievability=retention,
            )
        )
    return candidates, texts


def requires_edges(conn: psycopg.Connection[Any]) -> list[Edge]:
    rows = conn.execute(
        "SELECT from_concept_id, to_concept_id FROM kg_edges WHERE kind = %s", (REQUIRES_KIND,)
    ).fetchall()
    return [
        Edge(source=str(source), target=str(target), kind=REQUIRES_KIND) for source, target in rows
    ]


def known_states(conn: psycopg.Connection[Any], user_id: int) -> list[KnownState]:
    return [
        KnownState(
            concept=str(known.concept_id),
            state=known.state,
            confidence=float(CONFIDENCE_RANK[known.confidence]),
        )
        for known in known_for_user(conn, user_id)
    ]
