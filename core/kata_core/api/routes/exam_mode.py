"""Exam mode routes: start, read and end a session, store its result, and take captured questions.

The user id always comes from `current_user`. A question's text goes to the analysis lane and nowhere
else: it is never logged and never returned. The route reads the clock once per request, through
`request_time`, as core/kata_core/api/routes/jokes.py reads it through `datetime.now(UTC)`.
"""

from __future__ import annotations

import itertools
import logging
from dataclasses import asdict, replace
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StringConstraints

from kata_core.api.deps import Conn, current_user, get_cfg
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.exam_mode.lane import KIND_PAGE, KIND_SIGNAL, AnalysisLane, LaneItem, get_lane
from kata_core.exam_mode.rules import SHIPPED_RULES_PATH, RulesError, load_rules
from kata_core.model_routing import CLOUD_ENGINE, RoutingError, load_routing, resolve_chain
from kata_core.exam_mode.sessions import close_by_user, read_session, start_session
from kata_core.storage.exam_mode import (
    DEFAULT_SCORE_CAP,
    SessionRow,
    insert_signal,
    mark_signal,
    save_result,
    touch_activity,
)

router = APIRouter(prefix="/exam-mode")
logger = logging.getLogger(__name__)

STATUS_PENDING = "pending"
STATUS_FAILED = "failed"
# The task class whose first chain tier decides where the analysis runs: "cloud" sends it to the cloud.
EXAM_ANALYSE_CLASS = "exam_analyse"

# Request size bounds: a request over one of these is 422 before any row is written.
MAX_SITE_HOST_CHARS = 253  # the longest DNS name
MAX_CHOICES = 10
MAX_CHOICE_CHARS = 300
MAX_PICKED_TOPICS = 100

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]

_TICKETS = itertools.count(1)


def next_ticket() -> int:
    """A ticket for a new lane item. One counter for every route that queues items."""
    return next(_TICKETS)


def get_exam_lane(cfg: Cfg) -> AnalysisLane:
    """The process analysis lane. A dependency, so tests override it."""
    return get_lane(cfg)


Lane = Annotated[AnalysisLane, Depends(get_exam_lane)]


def request_time() -> datetime:
    """The request's clock reading. Tests patch this to run on a controlled clock."""
    return datetime.now(UTC)


def mark_dropped(conn: Conn, items: list[LaneItem]) -> None:
    """Set each dropped signal's row to `failed` with no analysis columns. Page items have no row. Called after a lane op."""
    for item in items:
        if item.kind != KIND_SIGNAL:
            continue
        mark_signal(
            conn,
            session_id=item.session_id,
            position=item.position,
            status=STATUS_FAILED,
            topic_id=None,
            proposed_topic=None,
            concept_ids=(),
            proposed_names=(),
            outcome="unknown",
            analysed_at=None,
        )


class StartIn(BaseModel):
    site_host: str = Field(default="", max_length=MAX_SITE_HOST_CHARS)


class ResultIn(BaseModel):
    result_date: date
    passed: bool
    score: str = Field(max_length=DEFAULT_SCORE_CAP)
    picked_topic_ids: list[int] = Field(max_length=MAX_PICKED_TOPICS)


class SignalIn(BaseModel):
    position: int = Field(ge=0)
    question: str
    choices: list[Annotated[str, StringConstraints(max_length=MAX_CHOICE_CHARS)]] = Field(
        max_length=MAX_CHOICES
    )
    picked: int | None = None


class PageIn(BaseModel):
    text: str


class RuleOut(BaseModel):
    id: str
    container: str
    option: str
    question: str
    picked: str
    groupBy: str | None


class RulesOut(BaseModel):
    version: int
    rules: list[RuleOut]


class SignalAcceptedOut(BaseModel):
    position: int
    status: str


class SignalRepeatOut(BaseModel):
    position: int
    recorded: bool


class PageAcceptedOut(BaseModel):
    status: str
    queued: bool


class SessionOut(BaseModel):
    id: int
    site_host: str
    started_at: datetime
    last_activity_at: datetime
    ended_at: datetime | None
    end_reason: str | None
    result_date: date | None
    passed: bool | None
    score: str | None
    picked_topic_ids: list[int]
    idle_timeout_seconds: int


def _idle_timeout(cfg: Config) -> int:
    return int(cfg.get("exam_mode", "idle_timeout_seconds"))


def _session_out(row: SessionRow, timeout_seconds: int) -> SessionOut:
    return SessionOut(**asdict(row), idle_timeout_seconds=timeout_seconds)


@router.post("/sessions", response_model=SessionOut)
def start(ctx: Caller, conn: Conn, cfg: Cfg, body: StartIn | None = None) -> SessionOut:
    """The user's open session, or a new one. An open session that has gone idle ends first."""
    timeout = _idle_timeout(cfg)
    site_host = "" if body is None else body.site_host
    row = start_session(conn, ctx.user_id, site_host, timeout, request_time())
    return _session_out(row, timeout)


@router.get(
    "/sessions/{session_id}",
    response_model=SessionOut,
    responses={404: {"description": "another user's session id, or an unknown id"}},
)
def get_one(session_id: int, ctx: Caller, conn: Conn, cfg: Cfg) -> SessionOut:
    """One of the user's sessions. 404 for another user's id or an unknown id."""
    timeout = _idle_timeout(cfg)
    row = read_session(conn, ctx.user_id, session_id, timeout, request_time())
    if row is None:
        raise HTTPException(status_code=404, detail="session not found")
    return _session_out(row, timeout)


def _rules_path(cfg: Config) -> Path:
    """The configured rules file, or the shipped one when `rules_path` is empty."""
    configured = str(cfg.get("exam_mode", "rules_path"))
    return Path(configured) if configured else SHIPPED_RULES_PATH


@router.get(
    "/rules",
    dependencies=[Depends(current_user)],
    response_model=RulesOut,
    responses={503: {"description": "rules file cannot be read or fails its checks"}},
)
def get_rules(cfg: Cfg) -> dict[str, Any]:
    """The answer-detection rules the extension reads. The file is read on every request.

    503 when the rules file cannot be read or fails its checks. The body does not name the file.
    """
    try:
        rules_path = _rules_path(cfg)
        rule_set = load_rules(
            rules_path,
            allowed_root=rules_path.parent,
            max_rules=int(cfg.get("exam_mode", "max_rules")),
            max_selector_chars=int(cfg.get("exam_mode", "max_selector_chars")),
        )
    except RulesError as exc:
        logger.warning("exam rules unavailable: %s", exc)
        raise HTTPException(status_code=503, detail="exam rules unavailable") from exc
    return {"version": rule_set.version, "rules": [asdict(rule) for rule in rule_set.rules]}


@router.post(
    "/sessions/{session_id}/end",
    response_model=SessionOut,
    responses={404: {"description": "another user's session id, or an unknown id"}},
)
def end(session_id: int, ctx: Caller, conn: Conn, cfg: Cfg) -> SessionOut:
    """End the session by the user's button. Idempotent: a session already ended returns 200 unchanged."""
    timeout = _idle_timeout(cfg)
    row = close_by_user(conn, ctx.user_id, session_id, timeout, request_time())
    if row is None:
        raise HTTPException(status_code=404, detail="session not found")
    return _session_out(row, timeout)


@router.post(
    "/sessions/{session_id}/result",
    response_model=SessionOut,
    responses={
        404: {"description": "another user's session id, or an unknown id"},
        422: {"description": "score over the cap"},
    },
)
def post_result(session_id: int, body: ResultIn, ctx: Caller, conn: Conn, cfg: Cfg) -> SessionOut:
    """Store the exam result on the session. 422 when the score is over the cap."""
    timeout = _idle_timeout(cfg)
    row = read_session(conn, ctx.user_id, session_id, timeout, request_time())
    if row is None:
        raise HTTPException(status_code=404, detail="session not found")
    save_result(conn, row.id, body.result_date, body.passed, body.score, body.picked_topic_ids)
    stored = replace(
        row,
        result_date=body.result_date,
        passed=body.passed,
        score=body.score,
        picked_topic_ids=list(body.picked_topic_ids),
    )
    return _session_out(stored, timeout)


@router.post(
    "/sessions/{session_id}/signals",
    status_code=202,
    responses={
        200: {"model": SignalRepeatOut},
        202: {"model": SignalAcceptedOut},
        404: {"description": "another user's session id, or an unknown id"},
        409: {"description": "session ended"},
        422: {"description": "question over max_question_chars"},
        503: {"description": "analysis lane full; the row is marked failed"},
    },
)
def post_signal(
    session_id: int, body: SignalIn, ctx: Caller, conn: Conn, cfg: Cfg, lane: Lane
) -> JSONResponse:
    """Record one captured question. 202 queued, 200 when the position is already recorded.

    409 when the session has ended. 422 when the question is over `max_question_chars`. The row is
    `failed` and the answer 503 when the lane is full. The question text is never logged or returned.
    """
    now = request_time()
    row = read_session(conn, ctx.user_id, session_id, _idle_timeout(cfg), now)
    if row is None:
        raise HTTPException(status_code=404, detail="session not found")
    if row.ended_at is not None:
        return JSONResponse(status_code=409, content={"detail": "session ended"})
    max_chars = int(cfg.get("exam_mode", "max_question_chars"))
    if len(body.question) > max_chars:
        raise HTTPException(status_code=422, detail=f"question over {max_chars} characters")

    if not insert_signal(conn, row.id, body.position, STATUS_PENDING):
        return JSONResponse(status_code=200, content={"position": body.position, "recorded": False})
    touch_activity(conn, row.id, now)

    item = LaneItem(
        ticket=next_ticket(),
        user_id=ctx.user_id,
        session_id=row.id,
        position=body.position,
        text=body.question,
        choices=tuple(body.choices),
        picked=body.picked,
    )
    accepted = lane.put(item, now.timestamp())
    mark_dropped(conn, lane.take_dropped())
    if not accepted:
        mark_signal(
            conn,
            session_id=row.id,
            position=body.position,
            status=STATUS_FAILED,
            topic_id=None,
            proposed_topic=None,
            concept_ids=(),
            proposed_names=(),
            outcome="unknown",
            analysed_at=None,
        )
        return JSONResponse(status_code=503, content={"detail": "analysis lane full"})
    return JSONResponse(
        status_code=202, content={"position": body.position, "status": STATUS_PENDING}
    )


@router.post(
    "/sessions/{session_id}/pages",
    status_code=202,
    responses={
        202: {"model": PageAcceptedOut},
        404: {"description": "another user's session id, or an unknown id"},
        409: {"description": "session ended"},
        413: {"description": "page over max_page_chars"},
        503: {"description": "analysis lane full"},
    },
)
def post_page(
    session_id: int, body: PageIn, ctx: Caller, conn: Conn, cfg: Cfg, lane: Lane
) -> JSONResponse:
    """Queue one page of text that no rule read, for the model fallback. 202 with `queued` true or false.

    409 when the session has ended. 413 when the text is over `max_page_chars`. `queued` is false,
    and nothing enters the lane, when the first tier of the `exam_analyse` model chain is "cloud".
    The lane holds the text in RAM only and writes no row for it. 503 when the lane is full. The text is never logged or returned.
    """
    now = request_time()
    row = read_session(conn, ctx.user_id, session_id, _idle_timeout(cfg), now)
    if row is None:
        raise HTTPException(status_code=404, detail="session not found")
    if row.ended_at is not None:
        return JSONResponse(status_code=409, content={"detail": "session ended"})
    max_chars = int(cfg.get("exam_mode", "max_page_chars"))
    if len(body.text) > max_chars:
        raise HTTPException(status_code=413, detail=f"page over {max_chars} characters")
    try:
        first_engine = resolve_chain(load_routing(cfg), EXAM_ANALYSE_CLASS)[0].engine
    except RoutingError:
        # The page is not queued: the chain is unusable, and the text must not reach the lane without one.
        logger.warning("exam page not queued: the exam_analyse model chain is unusable")
        return JSONResponse(status_code=202, content={"status": STATUS_PENDING, "queued": False})
    if first_engine == CLOUD_ENGINE:
        return JSONResponse(status_code=202, content={"status": STATUS_PENDING, "queued": False})

    touch_activity(conn, row.id, now)
    item = LaneItem(
        ticket=next_ticket(),
        user_id=ctx.user_id,
        session_id=row.id,
        position=0,
        text=body.text,
        choices=(),
        kind=KIND_PAGE,
    )
    accepted = lane.put(item, now.timestamp())
    mark_dropped(conn, lane.take_dropped())
    if not accepted:
        return JSONResponse(status_code=503, content={"detail": "analysis lane full"})
    return JSONResponse(status_code=202, content={"status": STATUS_PENDING, "queued": True})
