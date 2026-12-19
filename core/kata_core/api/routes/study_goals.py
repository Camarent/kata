"""Study goal routes: create, list, archive, and import a track's concepts into a goal.

The user id always comes from `current_user`; a body or query `user_id` is ignored. A goal or track of
another user answers 404, as a missing one does. A goal with no track answers 422 on import.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, StringConstraints

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.study.goals import (
    GoalHasNoTrack,
    GoalNotFound,
    ImportResult,
    StudyGoal,
    TrackNotFound,
    archive_goal,
    create_goal,
    import_track_concepts,
    list_goals,
)

MAX_GOAL_CHARS = 300
MAX_TRACK_ID = 2**63 - 1

router = APIRouter(prefix="/v1/study/goals")

Caller = Annotated[UserContext, Depends(current_user)]
GoalText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_GOAL_CHARS),
]


class GoalIn(BaseModel):
    text: GoalText
    track_id: int | None = Field(default=None, ge=1, le=MAX_TRACK_ID)


class GoalOut(BaseModel):
    id: int
    text: str
    track_id: int | None
    created_at: datetime
    archived_at: datetime | None
    concept_ids: list[int]


class ImportOut(BaseModel):
    matched: int
    unmatched: int


def _goal_out(goal: StudyGoal) -> GoalOut:
    return GoalOut(
        id=goal.id,
        text=goal.text,
        track_id=goal.track_id,
        created_at=goal.created_at,
        archived_at=goal.archived_at,
        concept_ids=goal.concept_ids,
    )


def _import_out(result: ImportResult) -> ImportOut:
    return ImportOut(matched=result.matched, unmatched=result.unmatched)


@router.post(
    "",
    status_code=201,
    response_model=GoalOut,
    responses={404: {"description": "no track with this id for the caller"}},
)
def post_goal(body: GoalIn, ctx: Caller, conn: Conn) -> GoalOut:
    """Create a goal of the caller, optionally linked to one of the caller's tracks."""
    try:
        return _goal_out(create_goal(conn, ctx.user_id, body.text, body.track_id))
    except TrackNotFound as exc:
        raise HTTPException(status_code=404, detail="track not found") from exc


@router.get("", response_model=list[GoalOut])
def get_goals(
    ctx: Caller, conn: Conn, include_archived: bool = Query(default=False)
) -> list[GoalOut]:
    """The caller's goals in creation order. Archived goals are listed only with include_archived."""
    return [_goal_out(goal) for goal in list_goals(conn, ctx.user_id, include_archived)]


@router.post(
    "/{goal_id}/archive",
    response_model=GoalOut,
    responses={404: {"description": "no goal with this id for the caller"}},
)
def post_archive(goal_id: int, ctx: Caller, conn: Conn) -> GoalOut:
    """Archive a goal of the caller. The row stays; it leaves the default list."""
    try:
        return _goal_out(archive_goal(conn, ctx.user_id, goal_id))
    except GoalNotFound as exc:
        raise HTTPException(status_code=404, detail="goal not found") from exc


@router.post(
    "/{goal_id}/import",
    response_model=ImportOut,
    responses={
        404: {"description": "no goal with this id for the caller"},
        422: {"description": "the goal has no track to import from"},
    },
)
def post_import(goal_id: int, ctx: Caller, conn: Conn) -> ImportOut:
    """Link the concepts that the linked track's labels match. Unmatched labels are counted only."""
    try:
        return _import_out(import_track_concepts(conn, ctx.user_id, goal_id))
    except GoalNotFound as exc:
        raise HTTPException(status_code=404, detail="goal not found") from exc
    except GoalHasNoTrack as exc:
        raise HTTPException(status_code=422, detail="goal has no track to import from") from exc
