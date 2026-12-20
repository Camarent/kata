"""Study report routes: the caller reports a concept or point as wrong, lists, accepts or rejects.

The user id always comes from `current_user`, never from the body or the path. A report of another
user is answered 404, the same as a missing one.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user
from kata_core.api.routes.tracks import MAX_BIGINT
from kata_core.auth.service import UserContext
from kata_core.study.reports import (
    ReportNotFound,
    ReportStateError,
    ReportTargetNotFound,
    StudyReport,
    accept_report,
    create_report,
    list_reports,
    reject_report,
)

MAX_NOTE_LENGTH = 2000

router = APIRouter()

Caller = Annotated[UserContext, Depends(current_user)]


class ReportIn(BaseModel):
    entity: Literal["concept", "point"]
    entity_id: int = Field(ge=1, le=MAX_BIGINT)
    note: str = Field(default="", max_length=MAX_NOTE_LENGTH)


class ReportOut(BaseModel):
    id: int
    entity: Literal["concept", "point"]
    entity_id: int
    note: str
    status: Literal["open", "accepted", "rejected"]
    prior_trust: str | None
    created_at: datetime
    reviewed_at: datetime | None


def _out(report: StudyReport) -> ReportOut:
    return ReportOut(
        id=report.id,
        entity=report.entity,
        entity_id=report.entity_id,
        note=report.note,
        status=report.status,
        prior_trust=report.prior_trust,
        created_at=report.created_at,
        reviewed_at=report.reviewed_at,
    )


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="report not found")


@router.post(
    "/v1/study/reports",
    status_code=201,
    response_model=ReportOut,
    responses={404: {"description": "the concept or point is not visible to the caller"}},
)
def create_report_route(body: ReportIn, ctx: Caller, conn: Conn) -> ReportOut:
    """Open a report on a concept or point: its trust drops to provisional until reviewed."""
    with conn.transaction():
        try:
            report = create_report(conn, ctx.user_id, body.entity, body.entity_id, body.note)
        except ReportTargetNotFound as err:
            raise HTTPException(status_code=404, detail="report target not found") from err
    return _out(report)


@router.get("/v1/study/reports", response_model=list[ReportOut])
def list_reports_route(ctx: Caller, conn: Conn) -> list[ReportOut]:
    """List the caller's own reports, oldest first."""
    return [_out(report) for report in list_reports(conn, ctx.user_id)]


@router.post(
    "/v1/study/reports/{report_id}/accept",
    response_model=ReportOut,
    responses={404: {"description": "no report of the caller has this id"}},
)
def accept_report_route(report_id: int, ctx: Caller, conn: Conn) -> ReportOut:
    """Accept an open report of the caller. The target keeps its provisional trust."""
    with conn.transaction():
        try:
            report = accept_report(conn, ctx.user_id, report_id)
        except ReportNotFound as err:
            raise _not_found() from err
        except ReportStateError as err:
            raise HTTPException(status_code=409, detail=str(err)) from err
    return _out(report)


@router.post(
    "/v1/study/reports/{report_id}/reject",
    response_model=ReportOut,
    responses={404: {"description": "no report of the caller has this id"}},
)
def reject_report_route(report_id: int, ctx: Caller, conn: Conn) -> ReportOut:
    """Reject an open report of the caller and restore the target's prior trust."""
    with conn.transaction():
        try:
            report = reject_report(conn, ctx.user_id, report_id)
        except ReportNotFound as err:
            raise _not_found() from err
        except ReportStateError as err:
            raise HTTPException(status_code=409, detail=str(err)) from err
    return _out(report)
