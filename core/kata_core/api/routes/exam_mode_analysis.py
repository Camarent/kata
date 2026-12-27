"""Exam mode worker routes: lease a captured question, post its analysis, or give it back.

Same worker auth as the jobs routes (`current_user`). The lane is process-wide, but every call is
scoped to the caller's user id: `next` leases the caller's oldest queued item, and a ticket of
another user gives 404. The analysis is written for the item's own user and session, even
when the session has ended. The question text is returned to the leasing worker only; it is never
logged.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, StringConstraints, ValidationError

from kata_core.api.deps import Conn, get_cfg, machine_or_user
from kata_core.api.routes.exam_mode import (
    MAX_CHOICE_CHARS,
    MAX_CHOICES,
    STATUS_PENDING,
    Lane,
    mark_dropped,
    next_ticket,
)
from kata_core.api.routes.exam_mode_import import Store as ImportStore
from kata_core.api.routes.job_usage import JobUsageIn
from kata_core.api.routes.usage import UsageOut
from kata_core.auth.service import AuthContext
from kata_core.config import Config
from kata_core.exam_mode.file_import import ImportFileError, PreviewStore, complete_import
from kata_core.exam_mode.lane import (
    IMPORT_KINDS,
    KIND_IMPORT,
    KIND_PAGE,
    QUESTION_KINDS,
    AnalysisLane,
    LaneItem,
)
from kata_core.exam_mode.matching import ExamAnalysisError, match_analysis, parse_analysis
from kata_core.storage.exam_mode import (
    insert_signal,
    lock_session,
    mark_signal,
    signal_position_floor,
)
from kata_core.storage.usage import add_usage, get_usage

router = APIRouter(prefix="/exam-mode/analysis")
logger = logging.getLogger(__name__)

STATUS_ANALYSED = "analysed"
# The 422 detail for a bad import output. The parse error text stays in the server log, never in the reply.
IMPORT_OUTPUT_INVALID = "import output is not valid"
OUTCOME_UNKNOWN = "unknown"
# The most questions one page reply may carry. A longer reply is 422 and the page is dropped.
MAX_PAGE_QUESTIONS = 50

NextCaller = Annotated[AuthContext, Depends(machine_or_user("exam.analysis.next"))]
OutputCaller = Annotated[AuthContext, Depends(machine_or_user("exam.analysis.output"))]
FailCaller = Annotated[AuthContext, Depends(machine_or_user("exam.analysis.fail"))]
Cfg = Annotated[Config, Depends(get_cfg)]


class NextOut(BaseModel):
    ticket: int
    user_id: int
    session_id: int
    position: int
    question: str
    choices: list[str]
    picked: int | None
    # KIND_SIGNAL: one question to analyse; KIND_PAGE: one page the worker reads into questions.
    kind: str


class PageQuestion(BaseModel):
    question: str
    choices: list[Annotated[str, StringConstraints(max_length=MAX_CHOICE_CHARS)]] = Field(
        max_length=MAX_CHOICES
    )
    picked: int | None = None


class PageOutput(BaseModel):
    questions: list[PageQuestion] = Field(max_length=MAX_PAGE_QUESTIONS)


def _now() -> datetime:
    """The request's clock reading. Tests patch this to run on a controlled clock."""
    return datetime.now(UTC)


def _mark_dropped(conn: Conn, store: PreviewStore, items: list[LaneItem]) -> None:
    """Mark the dropped signals failed, and discard the tickets of dropped file imports so they free their room."""
    for item in items:
        if item.kind == KIND_IMPORT:
            store.discard(item.ticket)
    mark_dropped(conn, items)


@router.get("/next", response_model=NextOut, responses={204: {"description": "lane empty"}})
def next_item(
    ctx: NextCaller, conn: Conn, lane: Lane, store: ImportStore, import_items: bool = False
) -> NextOut | Response:
    """Lease the oldest queued question for `lane_seconds`; with `import_items`, the oldest file import instead.

    204 when the lane has nothing of that kind.
    """
    kinds = IMPORT_KINDS if import_items else QUESTION_KINDS
    item = lane.lease(_now().timestamp(), ctx.user_id, kinds)
    _mark_dropped(conn, store, lane.take_dropped())
    if item is None:
        return Response(status_code=204)
    return NextOut(
        ticket=item.ticket,
        user_id=item.user_id,
        session_id=item.session_id,
        position=item.position,
        question=item.text,
        choices=list(item.choices),
        picked=item.picked,
        kind=item.kind,
    )


@router.post(
    "/{ticket}/output",
    status_code=204,
    responses={
        404: {"description": "unknown ticket, or a ticket leased to another user"},
        422: {"description": "bad reply body; the signal is marked failed and the item is dropped"},
    },
)
def post_output(
    ticket: int,
    body: Annotated[Any, Body()],
    ctx: OutputCaller,
    conn: Conn,
    cfg: Cfg,
    lane: Lane,
    store: ImportStore,
) -> Response:
    """Store the analysis of a leased question and complete the ticket. 422 drops it as failed."""
    now = _now()
    item = lane.leased_item(ticket, now.timestamp(), ctx.user_id)
    _mark_dropped(conn, store, lane.take_dropped())
    if item is None:
        # Returned, not raised: the connection commits on success only, and the drops above must stick.
        return JSONResponse(status_code=404, content={"detail": "ticket not found"})
    if item.kind == KIND_IMPORT:
        return _import_output(conn, cfg, store, lane, item, body, now)
    if item.kind == KIND_PAGE:
        return _page_output(conn, cfg, store, lane, item, body, now)
    try:
        parsed = parse_analysis(body, cfg)
    except ExamAnalysisError:
        mark_dropped(conn, [item])
        lane.complete(ticket)
        # A returned response, not a raised one: the connection commits on success only.
        return JSONResponse(
            status_code=422, content={"detail": "analysis reply has the wrong shape"}
        )
    found = match_analysis(conn, item.user_id, parsed)
    mark_signal(
        conn,
        session_id=item.session_id,
        position=item.position,
        status=STATUS_ANALYSED,
        topic_id=found.topic_id,
        proposed_topic=found.proposed_topic,
        concept_ids=found.concept_ids,
        proposed_names=found.proposed_names,
        outcome=found.outcome,
        analysed_at=now,
    )
    lane.complete(ticket)
    return Response(status_code=204)


def _import_output(
    conn: Conn,
    cfg: Config,
    store: PreviewStore,
    lane: AnalysisLane,
    item: LaneItem,
    body: Any,
    now: datetime,
) -> Response:
    """Make the worker's parse of a file the ticket's ready preview. 422 when the output is not valid.

    The import item is done either way. On 422 the ticket is discarded, so its GET is 404 and nothing is kept.
    Any other error discards the ticket too, so it does not stay pending until its TTL, then re-raises.
    """
    try:
        complete_import(conn, store, cfg, item.ticket, item.user_id, body, now.timestamp())
    except ImportFileError as exc:
        lane.complete(item.ticket)
        store.discard(item.ticket)
        logger.warning("import output rejected for ticket %s: %s", item.ticket, exc)
        return JSONResponse(status_code=422, content={"detail": IMPORT_OUTPUT_INVALID})
    except Exception:
        store.discard(item.ticket)
        raise
    lane.complete(item.ticket)
    return Response(status_code=204)


def _page_output(
    conn: Conn,
    cfg: Config,
    store: PreviewStore,
    lane: AnalysisLane,
    item: LaneItem,
    body: Any,
    now: datetime,
) -> Response:
    """Turn a page's questions into one pending signal and one analyse item each; the page item is done.

    Each question takes position `floor - 1 - offset`, one below the last, where `floor` is the session's
    `signal_position_floor`, so it never collides with a client position. A question the lane refuses is
    marked failed. 422 when the reply has the wrong shape or a question is over `max_question_chars`;
    the page item is completed either way, and nothing is queued.
    """
    try:
        page = PageOutput.model_validate(body)
    except ValidationError:
        lane.complete(item.ticket)
        return JSONResponse(status_code=422, content={"detail": "page reply has the wrong shape"})
    max_chars = int(cfg.get("exam_mode", "max_question_chars"))
    if any(len(question.question) > max_chars for question in page.questions):
        lane.complete(item.ticket)
        return JSONResponse(
            status_code=422, content={"detail": f"question over {max_chars} characters"}
        )
    lane.complete(item.ticket)
    lock_session(conn, item.user_id, item.session_id)
    floor = signal_position_floor(conn, item.session_id)
    queued: list[LaneItem] = []
    for offset, question in enumerate(page.questions):
        position = floor - 1 - offset
        if not insert_signal(conn, item.session_id, position, STATUS_PENDING):
            # The session row lock makes this unreachable; a silent skip would lose a capture.
            raise RuntimeError(f"signal position {position} taken under the session lock")
        queued.append(
            LaneItem(
                ticket=next_ticket(),
                user_id=item.user_id,
                session_id=item.session_id,
                position=position,
                text=question.question,
                choices=tuple(question.choices),
                picked=question.picked,
            )
        )
    for entry in queued:
        if not lane.put(entry, now.timestamp()):
            mark_dropped(conn, [entry])
    _mark_dropped(conn, store, lane.take_dropped())
    return Response(status_code=204)


@router.post(
    "/{ticket}/renew",
    status_code=204,
    responses={
        404: {"description": "unknown ticket, a ticket leased to another user, or an expired lease"}
    },
)
def post_renew(
    ticket: int, ctx: FailCaller, conn: Conn, store: ImportStore, lane: Lane
) -> Response:
    """Restart the lease of a question the caller leased, between the parts of a multi-part read.

    404 when the lease already expired: the item was re-queued or dropped, and the worker stops.
    """
    now = _now()
    renewed = lane.renew(ticket, now.timestamp(), ctx.user_id)
    _mark_dropped(conn, store, lane.take_dropped())
    if not renewed:
        return JSONResponse(status_code=404, content={"detail": "ticket not found"})
    return Response(status_code=204)


@router.post(
    "/{ticket}/fail",
    status_code=204,
    responses={404: {"description": "unknown ticket, or a ticket leased to another user"}},
)
def post_fail(ticket: int, ctx: FailCaller, conn: Conn, store: ImportStore, lane: Lane) -> Response:
    """Give a leased question back. It is retried once; on the final drop its signal is marked failed."""
    now = _now()
    item = lane.leased_item(ticket, now.timestamp(), ctx.user_id)
    _mark_dropped(conn, store, lane.take_dropped())
    if item is None:
        # Returned, not raised: the connection commits on success only, and the drops above must stick.
        return JSONResponse(status_code=404, content={"detail": "ticket not found"})
    lane.fail(ticket, now.timestamp())
    _mark_dropped(conn, store, lane.take_dropped())
    return Response(status_code=204)


def _leased_item(
    conn: Conn, store: ImportStore, lane: Lane, ticket: int, ctx: AuthContext
) -> LaneItem | None:
    """The item leased under `ticket` for the caller, or None. Expired drops are marked failed first."""
    item = lane.leased_item(ticket, _now().timestamp(), ctx.user_id)
    _mark_dropped(conn, store, lane.take_dropped())
    return item


def _ticket_not_found() -> JSONResponse:
    # Returned, not raised: the connection commits on success only, and the drops above must stick.
    return JSONResponse(status_code=404, content={"detail": "ticket not found"})


@router.get(
    "/{ticket}/usage",
    response_model=UsageOut,
    responses={404: {"description": "unknown ticket, or a ticket leased to another user"}},
)
def read_exam_usage(
    ticket: int, ctx: OutputCaller, conn: Conn, store: ImportStore, lane: Lane
) -> UsageOut | JSONResponse:
    """The question owner's spend and call count for today (UTC), for a question the caller leased."""
    item = _leased_item(conn, store, lane, ticket, ctx)
    if item is None:
        return _ticket_not_found()
    today = _now().date()
    micro_usd, calls = get_usage(conn, item.user_id, today)
    return UsageOut(day=today.isoformat(), micro_usd=micro_usd, calls=calls)


@router.post(
    "/{ticket}/usage",
    status_code=204,
    responses={
        404: {"description": "unknown ticket, or a ticket leased to another user"},
        422: {"description": "negative or non-integer micro_usd"},
    },
)
def record_exam_usage(
    ticket: int,
    body: JobUsageIn,
    ctx: OutputCaller,
    conn: Conn,
    store: ImportStore,
    lane: Lane,
) -> Response:
    """Add spend to the question owner's row for today (UTC), for a question the caller leased."""
    item = _leased_item(conn, store, lane, ticket, ctx)
    if item is None:
        return _ticket_not_found()
    add_usage(conn, item.user_id, _now().date(), body.micro_usd)
    return Response(status_code=204)
