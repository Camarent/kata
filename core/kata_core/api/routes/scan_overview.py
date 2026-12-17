"""Scan routes: the overview of one topic the caller can see. Read only.

The user id always comes from `current_user`. A topic the caller cannot see is a 404.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.scan.overview import topic_overview

router = APIRouter(prefix="/scan")

Caller = Annotated[UserContext, Depends(current_user)]


class ScanCountsOut(BaseModel):
    """Concept count per mark state; an unmarked concept counts as new."""

    new: int
    learning: int
    known: int


class ScanConceptOut(BaseModel):
    """One visible concept of the topic with the caller's mark state."""

    conceptId: int
    label: str
    state: Literal["new", "learning", "known"]


class ScanOverviewOut(BaseModel):
    """GET 200: one visible topic with its area and topic labels, counts and concepts ordered by label."""

    topicId: int
    area: str
    topic: str
    counts: ScanCountsOut
    concepts: list[ScanConceptOut]


@router.get(
    "/overview",
    response_model=ScanOverviewOut,
    responses={404: {"description": "topic not visible to the caller"}},
)
def get_scan_overview(topic_id: int, ctx: Caller, conn: Conn) -> dict[str, Any]:
    """Concepts of a visible topic with the caller's mark state and counts. 404 when the topic is not visible."""
    overview = topic_overview(conn, ctx.user_id, topic_id)
    if overview is None:
        raise HTTPException(status_code=404, detail="topic not found")
    return overview
