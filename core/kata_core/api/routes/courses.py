"""Course routes: POST queues a course from the caller's gaps, GET pages and reads, DELETE removes.

The user id always comes from `current_user`, never from the query, the body or the path.
Every route needs the `trainer` feature: when it is off the answer is 404 `feature disabled: trainer`.
"""

from __future__ import annotations

import json
from typing import Annotated, Any, NamedTuple

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user, get_cfg, require_feature
from kata_core.auth.service import UserContext
from kata_core.config import MAX_COURSES_UNLIMITED, Config
from kata_core.jobs.queue import enqueue
from kata_core.knowledge.mastery import base_score
from kata_core.learn.client import SECTION
from kata_core.storage.concepts import concept_definition, gap_concept_rows
from kata_core.trainer import publish, unpublish
from kata_core.trainer.gaps import GapRuleError, select_gaps
from kata_core.trainer.job_kinds import COURSE_GENERATE_KIND
from kata_core.trainer.rungs import START_RUNG_MAX, START_RUNG_MIN, start_rung
from kata_core.trainer.store import (
    Course,
    DuplicateCourseTitle,
    EmptyCourseTitle,
    count_courses,
    create_course,
    delete_course,
    get_course,
    list_courses,
    lock_user,
    replace_course,
    title_taken,
)

MIN_COURSE_LIMIT = 1
MAX_COURSE_LIMIT = 100
DEFAULT_COURSE_LIMIT = 50
MAX_BIGINT = 2**63 - 1  # Postgres bigint ceiling: a larger before_id would raise a DB error
_COURSE_NOT_FOUND = "course not found or not the caller's"
REGENERATE_BUSY_STATUSES = (
    "queued",
    "generating",
    "building",
)  # a course mid-build cannot be regenerated
PUBLISH_BUSY_STATES = (
    "queued",
    "building",
)  # a course mid-publish cannot be regenerated: the publish reads the source the regenerate rewrites
MISSING_STATE = "missing"  # a course concept no longer visible to the caller (deleted or foreign)
DESCRIPTION_MAX_CHARS = 200  # cut of a concept definition sent to the course.generate job

router = APIRouter(prefix="/v1/courses", dependencies=[Depends(require_feature("trainer"))])

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]


class CourseIn(BaseModel):
    concept_ids: list[int] | None = None
    title: str = ""
    learning_rung: int | None = Field(default=None, ge=START_RUNG_MIN, le=START_RUNG_MAX)


class CourseOut(BaseModel):
    id: int
    title: str
    status: str
    concept_ids: list[int]
    error: str | None
    created_at: str
    updated_at: str
    version: int  # the course version: 1 when created, +1 per regenerate
    publish_state: str  # learn-platform build: draft, queued, building, ready or failed
    open_url: str | None  # the learn course URL; set only when publish_state is `ready`


class CourseAcceptedOut(CourseOut):
    job_id: int


class CarriedConceptOut(BaseModel):
    id: int
    label: str  # empty when the concept is no longer visible
    state: str  # new, learning, known, or `missing`
    mastery: float  # 0..1 score of the caller; 0.0 when the concept has no score or is `missing`


class RegeneratePreviewOut(BaseModel):
    carried: list[CarriedConceptOut]  # kept concepts, not known, in course order
    added: list[CarriedConceptOut]  # gap concepts new since the course version
    dropped: list[CarriedConceptOut]  # course concepts now known, or no longer visible


class CoursePageOut(BaseModel):
    items: list[CourseOut]
    next_before_id: int | None
    limit: int  # the per-user course limit setting; 0 means unlimited
    total: int  # all the caller's courses, any status


def _open_url(course: Course, cfg: Config) -> str | None:
    """The learn course URL, set only when the course is `ready` on the learn platform."""
    if course.publish_state != "ready" or course.learn_course_id is None:
        return None
    return str(cfg.get(SECTION, "open_url_template")).format(learn_course_id=course.learn_course_id)


def _course_out(course: Course, cfg: Config) -> CourseOut:
    return CourseOut(
        id=course.id,
        title=course.title,
        status=course.status,
        concept_ids=course.concept_ids,
        error=course.error,
        created_at=course.created_at.isoformat(),
        updated_at=course.updated_at.isoformat(),
        version=course.version,
        publish_state=course.publish_state,
        open_url=_open_url(course, cfg),
    )


def _course_limit(cfg: Config) -> int:
    """The per-user course limit from `trainer.max_courses_per_user`; `MAX_COURSES_UNLIMITED` means none."""
    return int(cfg.get("trainer", "max_courses_per_user"))


def _check_title(title: str) -> None:
    """422 `course_title_empty` for an empty or whitespace-only title."""
    if not title.strip():
        raise HTTPException(
            status_code=422,
            detail={"code": "course_title_empty", "message": "course title is empty"},
        )


def _name_taken(title: str) -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={
            "code": "course_name_taken",
            "message": f"a course titled {title!r} already exists",
        },
    )


def _gap_inputs(
    conn: psycopg.Connection[Any], user_id: int, cfg: Config
) -> tuple[dict[str, str], dict[str, float], dict[str, str]]:
    """States, scores and labels of the concepts visible to `user_id`, keyed by concept id as text.

    A concept without a mark is `new`. A concept without stored mastery starts at the base score of its state.
    """
    bases = {
        state: float(cfg.get("knowledge", f"base_{state}"))
        for state in ("known", "learning", "new")
    }
    rows = gap_concept_rows(conn, user_id)
    states: dict[str, str] = {}
    scores: dict[str, float] = {}
    labels: dict[str, str] = {}
    for cid, label, state, score in rows:
        key = str(cid)
        states[key] = str(state)
        labels[key] = str(label)
        scores[key] = float(score) if score is not None else base_score(str(state), bases)
    return states, scores, labels


def _is_known(
    key: str, states: dict[str, str], scores: dict[str, float], known_threshold: float
) -> bool:
    """A visible concept is known when its state is `known` or its score reaches `known_threshold`.

    An id that is not visible to the user is not known, so select_gaps answers it with 422.
    """
    if key not in states:
        return False
    return states[key] == "known" or scores[key] >= known_threshold


def queue_course(
    conn: psycopg.Connection[Any],
    user_id: int,
    title: str,
    concept_ids: list[int] | None,
    learning_rung: int | None,
    cfg: Config,
) -> tuple[Course, int]:
    """Queue a course for `user_id` and its `course.generate` job; return the course and the job id.

    `concept_ids` None or empty selects the user's gaps; otherwise the named concepts are used as given,
    minus the ones that are known (`_is_known`). Named ids that are all known raise 422 `nothing_to_study`.
    `learning_rung` None takes `trainer.learning_start_rung`. Each concept in the job payload carries its
    `start_rung` (null for a known concept). Raises HTTPException (422, 409) before anything is written.
    Used by the create route and by the course-from-list and regenerate routes.
    """
    _check_title(title)
    lock_user(conn, user_id)
    limit = _course_limit(cfg)
    if limit != MAX_COURSES_UNLIMITED and count_courses(conn, user_id) >= limit:
        raise HTTPException(
            status_code=409,
            detail={"code": "course_limit", "message": f"course limit of {limit} reached"},
        )
    if title_taken(conn, user_id, title):
        raise _name_taken(title)
    rung = (
        int(cfg.get("trainer", "learning_start_rung")) if learning_rung is None else learning_rung
    )
    states, scores, labels = _gap_inputs(conn, user_id, cfg)
    known_threshold = float(cfg.get("knowledge", "known_threshold"))
    requested = [str(cid) for cid in concept_ids or []]
    explicit = [cid for cid in requested if not _is_known(cid, states, scores, known_threshold)]
    if requested and not explicit:
        raise HTTPException(
            status_code=422,
            detail={"code": "nothing_to_study", "message": "no concepts left to study"},
        )
    try:
        chosen = select_gaps(
            states,
            scores,
            explicit,
            known_threshold,
            int(cfg.get("trainer", "max_concepts")),
        )
    except GapRuleError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    try:
        course = create_course(
            conn,
            user_id,
            title,
            [int(cid) for cid in chosen],
            learning_rung=rung,
            learn_prefix=str(cfg.get(SECTION, "course_prefix")),
        )
    except EmptyCourseTitle as exc:
        raise HTTPException(
            status_code=422, detail={"code": "course_title_empty", "message": str(exc)}
        ) from exc
    except DuplicateCourseTitle as exc:
        raise _name_taken(title) from exc
    job_id = _enqueue_generate(
        conn, user_id, course.id, [int(cid) for cid in chosen], states, labels, rung
    )
    return course, job_id


def _enqueue_generate(
    conn: psycopg.Connection[Any],
    user_id: int,
    course_id: int,
    concept_ids: list[int],
    states: dict[str, str],
    labels: dict[str, str],
    learning_rung: int,
) -> int:
    """Queue the `course.generate` job of a course; each concept carries its `start_rung`.

    A concept with a definition also carries `description`, cut to `DESCRIPTION_MAX_CHARS`;
    the key is left out when the definition is empty.
    """
    concepts: list[dict[str, Any]] = []
    for cid in concept_ids:
        item: dict[str, Any] = {
            "id": cid,
            "label": labels[str(cid)],
            "start_rung": start_rung(states[str(cid)], learning_rung),
        }
        definition = concept_definition(conn, cid)[:DESCRIPTION_MAX_CHARS]
        if definition:
            item["description"] = definition
        concepts.append(item)
    payload: dict[str, Any] = {"course_id": course_id, "concepts": concepts}
    return enqueue(conn, user_id, json.dumps(payload), kind=COURSE_GENERATE_KIND)


class _CarryOver(NamedTuple):
    carried: list[int]  # course concepts still to study (new or learning), in course order
    added: list[int]  # gap concepts that are not in the course
    dropped: list[int]  # course concepts now known, or no longer visible
    states: dict[str, str]
    labels: dict[str, str]
    scores: dict[str, float]


def _carry_over(
    conn: psycopg.Connection[Any], user_id: int, course: Course, cfg: Config
) -> _CarryOver:
    """Split a course's concepts into carried, added and dropped against the caller's current state."""
    states, scores, labels = _gap_inputs(conn, user_id, cfg)
    carried = [cid for cid in course.concept_ids if states.get(str(cid), "known") != "known"]
    dropped = [cid for cid in course.concept_ids if cid not in carried]
    known_threshold = float(cfg.get("knowledge", "known_threshold"))
    gaps_exist = any(
        state != "known" and scores[key] < known_threshold for key, state in states.items()
    )
    added: list[int] = []
    if gaps_exist:
        try:
            chosen = select_gaps(
                states,
                scores,
                [],
                known_threshold,
                int(cfg.get("trainer", "max_concepts")),
            )
        except GapRuleError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        added = [int(key) for key in chosen if int(key) not in carried]
    return _CarryOver(carried, added, dropped, states, labels, scores)


def _carry_item(cid: int, carry: _CarryOver) -> CarriedConceptOut:
    key = str(cid)
    return CarriedConceptOut(
        id=cid,
        label=carry.labels.get(key, ""),
        state=carry.states.get(key, MISSING_STATE),
        mastery=carry.scores.get(key, 0.0),
    )


def regenerate_course(
    conn: psycopg.Connection[Any],
    user_id: int,
    course_id: int,
    cfg: Config,
) -> tuple[Course, int]:
    """Regenerate a course in place with its carry-over concepts; return the course and the job id.

    The concepts are the carried ones plus the added gap ones, each with its start rung from the course's
    `learning_rung`. The course row keeps its id and gets version+1; no new course row, so the course limit
    is not checked. Raises HTTPException (404, 409, 422) before anything is written; the course update and
    the job are one transaction.
    """
    with conn.transaction():
        lock_user(conn, user_id)
        course = get_course(conn, user_id, course_id)
        if course is None:
            raise HTTPException(status_code=404, detail="course not found")
        if course.status in REGENERATE_BUSY_STATUSES:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "course_busy",
                    "message": f"course is {course.status}; wait for it to finish",
                },
            )
        if course.publish_state in PUBLISH_BUSY_STATES:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "course_busy",
                    "message": f"course is {course.publish_state} upstream; wait for it to finish",
                },
            )
        carry = _carry_over(conn, user_id, course, cfg)
        concept_ids = carry.carried + carry.added
        if not concept_ids:
            raise HTTPException(
                status_code=422,
                detail={"code": "nothing_to_study", "message": "no concepts left to study"},
            )
        updated = replace_course(conn, user_id, course_id, concept_ids, course.learning_rung)
        if updated is None:
            raise HTTPException(status_code=404, detail="course not found")
        job_id = _enqueue_generate(
            conn, user_id, updated.id, concept_ids, carry.states, carry.labels, course.learning_rung
        )
    return updated, job_id


@router.post(
    "",
    status_code=202,
    response_model=CourseAcceptedOut,
    responses={
        409: {
            "description": "`course_limit` at the limit, or `course_name_taken` for a title "
            "the user already has"
        },
        422: {
            "description": "`course_title_empty`, the gap rule finds nothing to study, or a "
            "named concept is not visible to the caller"
        },
    },
)
def create_course_route(body: CourseIn, ctx: Caller, conn: Conn, cfg: Cfg) -> CourseAcceptedOut:
    """Queue a course for the given concepts, or for the caller's gaps when none are named.

    The course row and its `course.generate` job are written in one transaction. 422 when the title
    is empty, the rule finds nothing to study, or names a concept the caller cannot see. 409
    `course_limit` when the caller is at the limit, 409 `course_name_taken` when the title is taken
    (case, spaces and ends ignored). Errors return before the job is queued, so nothing is written.
    """
    course, job_id = queue_course(
        conn, ctx.user_id, body.title, body.concept_ids, body.learning_rung, cfg
    )
    return CourseAcceptedOut(**_course_out(course, cfg).model_dump(), job_id=job_id)


@router.get(
    "/{course_id}/regenerate-preview",
    response_model=RegeneratePreviewOut,
    responses={404: {"description": _COURSE_NOT_FOUND}},
)
def regenerate_preview_route(
    course_id: int, ctx: Caller, conn: Conn, cfg: Cfg
) -> RegeneratePreviewOut:
    """What regenerating the course would keep, add and drop, against the caller's current marks.

    `dropped` lists the concepts that leave the course. 404 when the course is missing or belongs
    to another user. Nothing is written.
    """
    course = get_course(conn, ctx.user_id, course_id)
    if course is None:
        raise HTTPException(status_code=404, detail="course not found")
    carry = _carry_over(conn, ctx.user_id, course, cfg)
    return RegeneratePreviewOut(
        carried=[_carry_item(cid, carry) for cid in carry.carried],
        added=[_carry_item(cid, carry) for cid in carry.added],
        dropped=[_carry_item(cid, carry) for cid in carry.dropped],
    )


@router.post(
    "/{course_id}/regenerate",
    status_code=202,
    response_model=CourseAcceptedOut,
    responses={
        404: {"description": _COURSE_NOT_FOUND},
        409: {"description": "`course_busy` while the course is queued, generating or building"},
        422: {"description": "`nothing_to_study` when no concept is left"},
    },
)
def regenerate_course_route(course_id: int, ctx: Caller, conn: Conn, cfg: Cfg) -> CourseAcceptedOut:
    """Regenerate a course in place: same id, version+1, concepts carried over plus new gaps.

    404 when the course is missing or foreign. 409 `course_busy` while it is queued, generating or
    building. 422 `nothing_to_study` when no concept is left.
    """
    course, job_id = regenerate_course(conn, ctx.user_id, course_id, cfg)
    return CourseAcceptedOut(**_course_out(course, cfg).model_dump(), job_id=job_id)


@router.get(
    "",
    response_model=CoursePageOut,
    responses={422: {"description": "`limit` outside 1..100"}},
)
def list_courses_route(
    ctx: Caller,
    conn: Conn,
    cfg: Cfg,
    limit: Annotated[int, Query(ge=MIN_COURSE_LIMIT, le=MAX_COURSE_LIMIT)] = DEFAULT_COURSE_LIMIT,
    before_id: Annotated[int | None, Query(ge=1, le=MAX_BIGINT)] = None,
) -> CoursePageOut:
    """One page of the caller's courses, newest first. `next_before_id` is set when the page is full.

    `limit` and `total` let the client show the course limit and how many courses are used.
    """
    courses = list_courses(conn, ctx.user_id, limit, before_id)
    items = [_course_out(course, cfg) for course in courses]
    next_before_id = items[-1].id if len(items) == limit else None
    return CoursePageOut(
        items=items,
        next_before_id=next_before_id,
        limit=_course_limit(cfg),
        total=count_courses(conn, ctx.user_id),
    )


@router.get(
    "/{course_id}",
    response_model=CourseOut,
    responses={404: {"description": _COURSE_NOT_FOUND}},
)
def get_course_route(course_id: int, ctx: Caller, conn: Conn, cfg: Cfg) -> CourseOut:
    """One course of the caller. 404 when it is missing or belongs to another user."""
    course = get_course(conn, ctx.user_id, course_id)
    if course is None:
        raise HTTPException(status_code=404, detail="course not found")
    return _course_out(course, cfg)


@router.delete(
    "/{course_id}",
    status_code=204,
    responses={404: {"description": _COURSE_NOT_FOUND}},
)
def delete_course_route(course_id: int, ctx: Caller, conn: Conn, cfg: Cfg) -> Response:
    """Delete one course of the caller. 404 when it is missing or belongs to another user.

    The local delete decides the status. With the learn integration on, a `course.unpublish` job
    deletes the course upstream under the learn id stored at creation (a later `course_prefix` change
    does not re-address it); the job runs off the request, so its failure never fails the request.
    """
    course = get_course(conn, ctx.user_id, course_id)
    if course is None or not delete_course(conn, ctx.user_id, course_id):
        raise HTTPException(status_code=404, detail="course not found")
    # A NULL learn_course_id predates the learn id column: no upstream id is known, nothing is queued.
    if publish.enabled(cfg) and course.learn_course_id is not None:
        enqueue(
            conn,
            ctx.user_id,
            json.dumps({"learn_id": course.learn_course_id}),
            kind=unpublish.KIND,
        )
    return Response(status_code=204)
