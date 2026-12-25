"""Study routes: post and list own attempts, read and write the study profile, list known concepts, read one ask.

The user id always comes from `current_user`, never from the body or the query. Attempts are append-only:
there is no update or delete route. Profile values are clamped by the profile store before they are stored.
"""

from __future__ import annotations

import math
from dataclasses import asdict
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, BeforeValidator, Field

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.study.asks import read_ask
from kata_core.study.attempts import NewAttempt, attempts_for_user, point_concept_id, write_attempt
from kata_core.study.daily_session import point_visible_to
from kata_core.study.grading import read_grade
from kata_core.study.known import FAILED_ANSWER_REASON, known_for_user, lower_after_failed_answer
from kata_core.study.profile import read_profile, write_profile
from kata_core.study.session import StudyProfile

MAX_LIST_ATTEMPTS = 500
DEFAULT_LIST_ATTEMPTS = 100
MAX_TEXT_CHARS = 2000

router = APIRouter(prefix="/v1/study")

Caller = Annotated[UserContext, Depends(current_user)]

Mode = Literal["quiz", "explain_back", "calibration", "daily", "cold_test", "build", "transcript"]
QType = Literal["recall", "why", "apply", "compare", "explain", "project"]
Verdict = Literal["correct", "partial", "wrong", "skipped"]
Grader = Literal["exact", "model", "check", "self"]
WrongKind = Literal["missing", "confused_with", "wrong_fact", "other"]


class AttemptIn(BaseModel):
    mode: Mode
    qtype: QType
    verdict: Verdict
    grader: Grader
    point_id: int | None = None
    concept_id: int | None = None
    asked: str = Field(default="", max_length=MAX_TEXT_CHARS)
    answer: str = Field(default="", max_length=MAX_TEXT_CHARS)
    wrong_kind: WrongKind | None = None
    wrong_detail: str = Field(default="", max_length=MAX_TEXT_CHARS)
    confused_concept_id: int | None = None
    model: str = Field(default="", max_length=MAX_TEXT_CHARS)
    prompt_version: str = Field(default="", max_length=MAX_TEXT_CHARS)
    duration_ms: int | None = Field(default=None, ge=0)


class AttemptCreated(BaseModel):
    id: int


class AttemptOut(BaseModel):
    id: int
    point_id: int | None
    concept_id: int | None
    mode: str
    qtype: str
    verdict: str
    grader: str
    created_at: datetime


def _finite_or_none(value: object) -> object:
    # NaN and inf become None first: a 422 that echoes NaN cannot be rendered as JSON.
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


FiniteFloat = Annotated[float, BeforeValidator(_finite_or_none)]


class ProfileIn(BaseModel):
    daily_cap: int = Field(ge=1)
    daily_minutes: int = Field(ge=1)
    seconds_per_item: Annotated[FiniteFloat, Field(gt=0)]
    interval_bias: FiniteFloat
    target_retention: FiniteFloat
    notify: bool = False


class ProfileOut(ProfileIn):
    pass


class KnownOut(BaseModel):
    concept_id: int
    state: str
    confidence: str
    basis: str | None


class AskOut(BaseModel):
    job_id: int
    status: str
    output: dict[str, Any] | None


class GradeOut(BaseModel):
    status: Literal["pending", "graded", "failed"]
    verdict: Verdict | None = None
    quote: str
    ask_id: int
    attempt_id: int | None = None


def _profile_out(profile: StudyProfile) -> ProfileOut:
    return ProfileOut(**asdict(profile))


def _failed_answer_concept_id(conn: psycopg.Connection[Any], body: AttemptIn) -> int:
    """The concept a wrong attempt is about: the body's concept, else the concept of its point."""
    if body.concept_id is not None:
        return body.concept_id
    if body.point_id is None:
        raise RuntimeError("attempt names neither a point nor a concept after validation")
    return point_concept_id(conn, body.point_id)


@router.post(
    "/attempts",
    status_code=201,
    responses={
        422: {
            "description": "the attempt names no point or concept, or a point or concept is unknown"
        }
    },
)
def post_attempt(body: AttemptIn, ctx: Caller, conn: Conn) -> AttemptCreated:
    """Store one attempt of the caller and advance its point state with the caller's target retention."""
    if body.point_id is not None and not point_visible_to(conn, ctx.user_id, body.point_id):
        raise HTTPException(status_code=422, detail="point not visible to the caller")
    attempt = NewAttempt(
        user_id=ctx.user_id,
        mode=body.mode,
        qtype=body.qtype,
        verdict=body.verdict,
        grader=body.grader,
        at=datetime.now(UTC),
        point_id=body.point_id,
        concept_id=body.concept_id,
        asked=body.asked,
        answer=body.answer,
        wrong_kind=body.wrong_kind,
        wrong_detail=body.wrong_detail,
        confused_concept_id=body.confused_concept_id,
        model=body.model,
        prompt_version=body.prompt_version,
        duration_ms=body.duration_ms,
    )
    profile = read_profile(conn, ctx.user_id)
    try:
        attempt_id = write_attempt(conn, attempt, target_retention=profile.target_retention)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except psycopg.errors.ForeignKeyViolation as exc:
        raise HTTPException(status_code=422, detail="unknown point or concept") from exc
    if body.verdict == "wrong":
        lower_after_failed_answer(
            conn,
            ctx.user_id,
            _failed_answer_concept_id(conn, body),
            FAILED_ANSWER_REASON,
            attempt_id,
        )
    return AttemptCreated(id=attempt_id)


@router.get("/attempts")
def list_attempts(
    ctx: Caller,
    conn: Conn,
    limit: Annotated[int, Query(ge=1, le=MAX_LIST_ATTEMPTS)] = DEFAULT_LIST_ATTEMPTS,
) -> list[AttemptOut]:
    """The caller's attempts, newest first, up to `limit`."""
    return [AttemptOut(**asdict(stored)) for stored in attempts_for_user(conn, ctx.user_id, limit)]


@router.get("/profile")
def get_profile(ctx: Caller, conn: Conn) -> ProfileOut:
    """The caller's study profile; the defaults when none is stored."""
    return _profile_out(read_profile(conn, ctx.user_id))


@router.put("/profile")
def put_profile(body: ProfileIn, ctx: Caller, conn: Conn) -> ProfileOut:
    """Store the caller's study profile. target_retention and interval_bias come back clamped to their ranges."""
    stored = write_profile(
        conn,
        ctx.user_id,
        StudyProfile(
            daily_cap=body.daily_cap,
            daily_minutes=body.daily_minutes,
            seconds_per_item=body.seconds_per_item,
            interval_bias=body.interval_bias,
            target_retention=body.target_retention,
            notify=body.notify,
        ),
    )
    return _profile_out(stored)


@router.get("/known")
def list_known(ctx: Caller, conn: Conn) -> list[KnownOut]:
    """Every concept the caller has a known state for."""
    return [KnownOut(**asdict(known)) for known in known_for_user(conn, ctx.user_id)]


@router.get(
    "/asks/{job_id}",
    responses={404: {"description": "no study ask with this id for the caller"}},
)
def get_ask(job_id: int, ctx: Caller, conn: Conn) -> AskOut:
    """One study ask of the caller. 404 for a missing ask and for another user's ask."""
    state = read_ask(conn, job_id, ctx.user_id)
    if state is None:
        raise HTTPException(status_code=404, detail="ask not found")
    return AskOut(job_id=state.job_id, status=state.status, output=state.output)


@router.get(
    "/asks/{job_id}/grade",
    responses={404: {"description": "no grade ask with this id for the caller"}},
)
def get_grade(job_id: int, ctx: Caller, conn: Conn) -> GradeOut:
    """The grade of one grade ask of the caller: pending, graded with its verdict, or failed.

    404 for a missing ask, another user's ask and an ask that is not a grade ask.
    """
    reading = read_grade(conn, job_id, ctx.user_id)
    if reading is None:
        raise HTTPException(status_code=404, detail="grade not found")
    return GradeOut(
        status=reading.status,
        verdict=reading.verdict,
        quote=reading.quote,
        ask_id=reading.ask_id,
        attempt_id=reading.attempt_id,
    )
