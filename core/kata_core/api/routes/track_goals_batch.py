"""Track goals of many tracks in one request: GET /v1/tracks/goals?track_ids=1,2,3.

Answers {"goals": {"<track_id>": [GoalOut, ...]}}. A track that is missing or belongs to another user is
omitted, never 404. More than 50 ids, or an id that is not a positive integer, is 422. Needs the `planning`
feature, like the per-track goal routes.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from kata_core.api.deps import Conn, current_user, get_cfg, require_feature
from kata_core.api.routes.track_goals import MAX_BIGINT, GoalOut, goal_out
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.planning.goals_store import list_goals
from kata_core.planning.tracks_store import get_track

MAX_TRACK_IDS = 50

router = APIRouter(
    prefix="/v1/tracks",
    dependencies=[Depends(require_feature("planning"))],
)

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]


class GoalsBatchOut(BaseModel):
    goals: dict[str, list[GoalOut]]


def _parse_track_ids(raw: str) -> list[int]:
    """The distinct ids in `raw`, in order. 422 when there are more than MAX_TRACK_IDS or one is not a valid id."""
    ids: list[int] = []
    for part in raw.split(","):
        try:
            value = int(part)
        except ValueError:
            raise HTTPException(status_code=422, detail="track_ids must be integers") from None
        if not 1 <= value <= MAX_BIGINT:
            raise HTTPException(status_code=422, detail="track_ids must be positive integers")
        if value not in ids:
            ids.append(value)
    if len(ids) > MAX_TRACK_IDS:
        raise HTTPException(status_code=422, detail=f"at most {MAX_TRACK_IDS} track_ids")
    return ids


@router.get(
    "/goals",
    response_model=GoalsBatchOut,
    responses={
        422: {"description": "more than 50 ids, or an id that is not a positive integer"},
    },
)
def list_goals_batch_route(
    ctx: Caller, conn: Conn, cfg: Cfg, track_ids: Annotated[str, Query()]
) -> GoalsBatchOut:
    """The goals of each track the caller owns, with progress, velocity and pace. Other tracks are omitted."""
    window_days = int(cfg.get("planning", "velocity_window_days"))
    goals: dict[str, list[GoalOut]] = {}
    for track_id in _parse_track_ids(track_ids):
        if get_track(conn, ctx.user_id, track_id) is None:
            continue
        goals[str(track_id)] = [
            goal_out(conn, ctx.user_id, goal, window_days)
            for goal in list_goals(conn, ctx.user_id, track_id)
        ]
    return GoalsBatchOut(goals=goals)
