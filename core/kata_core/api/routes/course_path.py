"""Path routes: plan the path of a goal, read it, edit its outline and start it.

A path is a course of kind `path` for one track goal, with one lesson per outline entry. Planning
queues no job and calls no model: the lessons come from the goal's concepts and their states.
Every route needs the `trainer` feature. A drill, a missing course or another user's course is 404.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Path, Response
from pydantic import BaseModel, Field, StringConstraints

from kata_core.api.deps import Conn, current_user, get_cfg, require_feature
from kata_core.api.routes.courses import (
    MAX_BIGINT,
    _nothing_to_study,
    _open_url,
    check_new_course,
    create_course_row,
)
from kata_core.api.routes.track_goals import _goal_on_track
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.planning.goals_store import goal_concepts, list_sources
from kata_core.trainer.course_gaps import gap_inputs
from kata_core.trainer.lesson_answers import (
    AlreadyAnswered,
    LessonNotReady,
    QuestionOutOfRange,
    answer_check,
)
from kata_core.trainer.lesson_job import (
    NoSources,
    OutlineNotAccepted,
    PayloadTooLarge,
    open_lesson,
    write_course_files,
)
from kata_core.trainer.lesson_store import (
    Lesson,
    LessonAnswer,
    LessonEntry,
    LessonStarted,
    accept_outline,
    STARTED_STATUSES,
    list_lessons,
    make_path,
    path_of_goal,
    replace_outline,
)
from kata_core.trainer.outline import LESSON_TITLE_MAX_CHARS, OutlineLesson
from kata_core.trainer.path_plan import plan_lessons
from kata_core.trainer.store import Course, get_course, lock_user

MISSING_STATE = "missing"  # a lesson concept no longer visible to the caller (deleted or foreign)

router = APIRouter(
    prefix="/v1",
    dependencies=[Depends(require_feature("trainer"))],
)

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]
Ident = Annotated[int, Path(ge=1, le=MAX_BIGINT)]
Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=LESSON_TITLE_MAX_CHARS),
]


class LessonIn(BaseModel):
    id: int | None = Field(default=None, ge=1, le=MAX_BIGINT)  # null adds a lesson
    title: Title
    concept_ids: list[int]


class OutlineIn(BaseModel):
    lessons: list[LessonIn] = Field(min_length=1)


class LessonConceptOut(BaseModel):
    id: int
    label: str  # empty when the concept is no longer visible
    state: str  # new, learning, known, or `missing`


class CheckOut(BaseModel):
    index: int
    question: str
    concept_id: int  # the concept this question checks; its state is in the lesson's concepts
    choices: list[str]
    answered: bool
    choice: int | None  # the chosen index; null until the question is answered
    correct: bool | None  # whether the chosen index is right; null until answered
    right_index: int | None  # the right index; null until answered, never before


class LessonOut(BaseModel):
    id: int
    title: str
    concepts: list[LessonConceptOut]
    status: str  # planned, generating, failed, ready or done
    error: str | None  # the error code of a failed lesson
    check: list[CheckOut]  # empty until the lesson has content


class PathOut(BaseModel):
    course_id: int
    title: str  # the goal name
    goal_id: int | None
    accepted: bool  # the outline was started
    publish_state: str
    open_url: str | None
    next_lesson_id: int | None  # the first lesson not done; null before the start
    lessons: list[LessonOut]


class CheckIn(BaseModel):
    question: int = Field(ge=0)  # the index of the question in the lesson's check
    choice: int = Field(ge=0)  # the index of the chosen answer


class CheckAnswerOut(BaseModel):
    correct: bool
    right_index: int  # shown at once: the answer is recorded
    state: str  # the state of the question's concept now: new, learning or known
    path: PathOut


def _path_course(conn: psycopg.Connection[Any], user_id: int, course_id: int) -> Course:
    """The path course of `user_id`. 404 when it is missing, foreign or a drill.

    A path whose goal was deleted is still a path: its goal_id is None.
    """
    course = get_course(conn, user_id, course_id)
    if course is None or course.kind != "path":
        raise HTTPException(status_code=404, detail="path not found")
    return course


def _goal_of(course: Course) -> int:
    """The goal of a path. 409 `goal_gone` when the goal was deleted: a write needs its sources."""
    if course.goal_id is None:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "goal_gone",
                "message": "the goal of this path was deleted; remove the course instead",
            },
        )
    return course.goal_id


def _check_out(index: int, item: dict[str, Any], answer: LessonAnswer | None) -> CheckOut:
    return CheckOut(
        index=index,
        question=str(item["question"]),
        concept_id=int(item["concept_id"]),
        choices=[str(choice) for choice in item["choices"]],
        answered=answer is not None,
        choice=None if answer is None else answer.choice,
        correct=None if answer is None else answer.correct,
        right_index=None if answer is None else int(item["answer_index"]),
    )


def _lesson_out(lesson: Lesson, states: dict[str, str], labels: dict[str, str]) -> LessonOut:
    answers = {answer.question_index: answer for answer in lesson.answers}
    items: list[dict[str, Any]] = (lesson.content or {}).get("check") or []
    return LessonOut(
        id=lesson.id,
        title=lesson.title,
        concepts=[
            LessonConceptOut(
                id=cid,
                label=labels.get(str(cid), ""),
                state=states.get(str(cid), MISSING_STATE),
            )
            for cid in lesson.concept_ids
        ],
        status=lesson.status,
        error=lesson.error,
        check=[_check_out(index, item, answers.get(index)) for index, item in enumerate(items)],
    )


def _path_out(conn: psycopg.Connection[Any], user_id: int, course: Course, cfg: Config) -> PathOut:
    """The path as the caller reads it: lessons with concepts, checks and the next lesson."""
    lessons = list_lessons(conn, user_id, course.id) or []
    states, _, labels = gap_inputs(conn, user_id, cfg)
    open_lessons = [lesson for lesson in lessons if lesson.status != "done"]
    accepted = course.outline_accepted_at is not None
    return PathOut(
        course_id=course.id,
        title=course.title,
        goal_id=course.goal_id,
        accepted=accepted,
        publish_state=course.publish_state,
        open_url=_open_url(course, cfg),
        next_lesson_id=open_lessons[0].id if accepted and open_lessons else None,
        lessons=[_lesson_out(lesson, states, labels) for lesson in lessons],
    )


def _concept_ids(lessons: Sequence[OutlineLesson]) -> list[int]:
    """Each concept id of the outline once, in outline order."""
    ids: list[int] = []
    for lesson in lessons:
        for cid in lesson.concept_ids:
            if int(cid) not in ids:
                ids.append(int(cid))
    return ids


@router.post(
    "/tracks/{track_id}/goals/{goal_id}/course",
    status_code=201,
    response_model=PathOut,
    responses={
        200: {
            "model": PathOut,
            "description": "the goal already has its path; that path, and no second one",
        },
        404: {"description": "the goal is missing or not on the track"},
        409: {
            "description": "`no_sources` (the goal has no source), or `course_limit` or "
            "`course_name_taken`"
        },
        422: {"description": "`nothing_to_study`: every concept is known or the goal has none"},
    },
)
def plan_path_route(
    track_id: Ident, goal_id: Ident, response: Response, ctx: Caller, conn: Conn, cfg: Cfg
) -> PathOut:
    """Plan the path of a goal: one lesson per concept not known, in outline order. No job is queued.

    201 with the new path, titled with the goal name. 200 with the existing path when the goal has one.
    Nothing is written on a refusal.
    """
    with conn.transaction():
        lock_user(conn, ctx.user_id)
        goal = _goal_on_track(conn, ctx.user_id, track_id, goal_id)
        existing = path_of_goal(conn, ctx.user_id, goal_id)
        if existing is not None:
            response.status_code = 200
            return _path_out(conn, ctx.user_id, existing, cfg)
        if not list_sources(conn, ctx.user_id, goal_id):
            raise HTTPException(
                status_code=409,
                detail={"code": "no_sources", "message": "the goal has no source to plan from"},
            )
        lessons = plan_lessons(conn, ctx.user_id, goal_id, cfg)
        if not lessons:
            raise _nothing_to_study()
        check_new_course(conn, ctx.user_id, goal.name, cfg)
        rung = int(cfg.get("trainer", "learning_start_rung"))
        course = create_course_row(conn, ctx.user_id, goal.name, _concept_ids(lessons), rung, cfg)
        make_path(conn, ctx.user_id, course.id, goal_id, lessons)
        path = _path_course(conn, ctx.user_id, course.id)
        return _path_out(conn, ctx.user_id, path, cfg)


@router.get(
    "/courses/{course_id}/path",
    response_model=PathOut,
    responses={404: {"description": "the path is missing, foreign or a drill"}},
)
def get_path_route(course_id: Ident, ctx: Caller, conn: Conn, cfg: Cfg) -> PathOut:
    """The path of a course: its lessons, their concepts, status, error and check questions.

    A check question shows its right index only once it is answered.
    """
    course = _path_course(conn, ctx.user_id, course_id)
    return _path_out(conn, ctx.user_id, course, cfg)


@router.put(
    "/courses/{course_id}/path/outline",
    response_model=PathOut,
    responses={
        404: {"description": "the path is missing, foreign or a drill"},
        409: {
            "description": "`lesson_started`: a started lesson is removed or changes concepts; "
            "`goal_gone`: the goal was deleted"
        },
        422: {
            "description": "an empty list or title, a title over 120 characters, a concept that "
            "is not one of the goal or stands twice, a lesson with no concept "
            "(`empty_concepts`), a lesson id sent twice (`lesson_id_repeated`), or a lesson id "
            "not of the path"
        },
    },
)
def replace_outline_route(
    course_id: Ident, body: OutlineIn, ctx: Caller, conn: Conn, cfg: Cfg
) -> PathOut:
    """Replace the outline of a path: rename, reorder, remove and add lessons. Nothing is written on a refusal.

    A planned or failed lesson may be removed. A generating, ready or done lesson must stay with
    the same concepts, else 409 `lesson_started`.
    """
    with conn.transaction():
        course = _path_course(conn, ctx.user_id, course_id)
        goal_id = _goal_of(course)
        goal_ids = {concept.concept_id for concept in goal_concepts(conn, ctx.user_id, goal_id)}
        # A started lesson keeps the concepts it holds, even one detached from the goal since.
        held = {
            lesson.id: set(lesson.concept_ids)
            for lesson in list_lessons(conn, ctx.user_id, course.id) or []
            if lesson.status in STARTED_STATUSES
        }
        seen: set[int] = set()
        seen_lesson_ids: set[int] = set()
        entries: list[LessonEntry] = []
        for lesson in body.lessons:
            if not lesson.concept_ids:
                raise HTTPException(
                    status_code=422,
                    detail={
                        "code": "empty_concepts",
                        "message": f"lesson {lesson.title!r} has no concept",
                    },
                )
            if lesson.id is not None:
                if lesson.id in seen_lesson_ids:
                    raise HTTPException(
                        status_code=422,
                        detail={
                            "code": "lesson_id_repeated",
                            "message": f"lesson {lesson.id} is sent more than once",
                        },
                    )
                seen_lesson_ids.add(lesson.id)
            allowed = goal_ids | held.get(lesson.id, set()) if lesson.id is not None else goal_ids
            for cid in lesson.concept_ids:
                if cid not in allowed:
                    raise HTTPException(
                        status_code=422,
                        detail={
                            "code": "concept_not_in_goal",
                            "message": f"concept {cid} is not a concept of the goal",
                        },
                    )
                if cid in seen:
                    raise HTTPException(
                        status_code=422,
                        detail={
                            "code": "concept_repeated",
                            "message": f"concept {cid} stands in the outline more than once",
                        },
                    )
                seen.add(cid)
            entries.append(
                LessonEntry(
                    lesson_id=lesson.id,
                    title=lesson.title,
                    concept_ids=tuple(lesson.concept_ids),
                )
            )
        try:
            replace_outline(conn, ctx.user_id, course.id, entries)
        except LessonStarted as exc:
            raise HTTPException(
                status_code=409, detail={"code": "lesson_started", "message": str(exc)}
            ) from exc
        except ValueError as exc:
            raise HTTPException(
                status_code=422, detail={"code": "lesson_not_in_path", "message": str(exc)}
            ) from exc
        write_course_files(conn, ctx.user_id, course, cfg)
        return _path_out(conn, ctx.user_id, course, cfg)


@router.post(
    "/courses/{course_id}/path/start",
    response_model=PathOut,
    responses={404: {"description": "the path is missing, foreign or a drill"}},
)
def start_path_route(course_id: Ident, ctx: Caller, conn: Conn, cfg: Cfg) -> PathOut:
    """Accept the outline of a path, which starts it. Repeating the call keeps the first time."""
    with conn.transaction():
        _path_course(conn, ctx.user_id, course_id)
        accept_outline(conn, ctx.user_id, course_id)
        course = _path_course(conn, ctx.user_id, course_id)
    return _path_out(conn, ctx.user_id, course, cfg)


@router.post(
    "/courses/{course_id}/lessons/{lesson_id}/open",
    status_code=202,
    response_model=PathOut,
    responses={
        404: {"description": "the path or the lesson is missing, foreign or a drill"},
        409: {
            "description": "`outline_not_started`: the outline is not accepted; `no_sources`: "
            "the goal has no source; `goal_gone`: the goal was deleted"
        },
        422: {"description": "`payload_too_large`: the lesson payload is over the relay cap"},
    },
)
def open_lesson_route(
    course_id: Ident, lesson_id: Ident, ctx: Caller, conn: Conn, cfg: Cfg
) -> PathOut:
    """Queue the job of a lesson the learner reaches. A lesson already generating, ready or done queues none."""
    with conn.transaction():
        course = _path_course(conn, ctx.user_id, course_id)
        _goal_of(course)
        try:
            open_lesson(conn, ctx.user_id, course.id, lesson_id, cfg)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail="lesson not found") from exc
        except OutlineNotAccepted as exc:
            raise HTTPException(
                status_code=409, detail={"code": "outline_not_started", "message": str(exc)}
            ) from exc
        except NoSources as exc:
            raise HTTPException(
                status_code=409, detail={"code": "no_sources", "message": str(exc)}
            ) from exc
        except PayloadTooLarge as exc:
            raise HTTPException(
                status_code=422, detail={"code": "payload_too_large", "message": str(exc)}
            ) from exc
        return _path_out(conn, ctx.user_id, course, cfg)


@router.post(
    "/courses/{course_id}/lessons/{lesson_id}/check",
    response_model=CheckAnswerOut,
    responses={
        404: {"description": "the path or the lesson is missing, foreign or a drill"},
        409: {
            "description": "`lesson_not_ready`: the lesson has no content yet; `already_answered`: "
            "the question was answered with another choice"
        },
        422: {
            "description": "`question_out_of_range`: the question or the choice is not the lesson's"
        },
    },
)
def check_lesson_route(
    course_id: Ident, lesson_id: Ident, body: CheckIn, ctx: Caller, conn: Conn, cfg: Cfg
) -> CheckAnswerOut:
    """Answer one check question of a lesson: the answer is stored once and its evidence written.

    The same question with the same choice answers the same again and writes nothing. Another
    choice for an answered question is 409 `already_answered`.
    """
    with conn.transaction():
        course = _path_course(conn, ctx.user_id, course_id)
        try:
            result = answer_check(
                conn, ctx.user_id, course.id, lesson_id, body.question, body.choice, cfg
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail="lesson not found") from exc
        except LessonNotReady as exc:
            raise HTTPException(
                status_code=409, detail={"code": "lesson_not_ready", "message": str(exc)}
            ) from exc
        except AlreadyAnswered as exc:
            raise HTTPException(
                status_code=409, detail={"code": "already_answered", "message": str(exc)}
            ) from exc
        except QuestionOutOfRange as exc:
            raise HTTPException(
                status_code=422, detail={"code": "question_out_of_range", "message": str(exc)}
            ) from exc
        path = _path_out(conn, ctx.user_id, course, cfg)
    return CheckAnswerOut(
        correct=result.correct, right_index=result.right_index, state=result.state, path=path
    )
