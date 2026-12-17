"""Learn routes: the signed-in user's topic statuses of one course, read from the learn platform.

GET `/v1/learn/courses/{course}/topic-stats` asks the learn platform for the learner's topic stats
(the learner is the OIDC subject of the user) and answers `{"groups": {<group>: <status>}}`, where
each status is `new`, `learning` or `known` (kata_core.learn.status_map.map_group).
Upstream failures map to HTTP: not found 404, rejected credentials or other errors 502, the
platform's own 502 and 504 pass through, a network failure 504. With `[learn_api] base_url`
empty the route answers 404 `feature disabled: learn_api`.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException

from kata_core.api.deps import Conn, current_user, get_cfg
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.learn.client import (
    LearnClient,
    LearnError,
    NetworkError,
    NotFound,
    UpstreamError,
    learn_client,
)
from kata_core.learn.status_map import map_group
from kata_core.storage.users import get_sub

router = APIRouter(prefix="/v1/learn")

Caller = Annotated[UserContext, Depends(current_user)]

PASS_THROUGH = (502, 504)
COUNT_KEYS = ("total", "unseen", "learning", "mature")


def _client(cfg: Config) -> LearnClient:
    """The learn client for this app's config; 404 while the learn integration is off."""
    client = learn_client(cfg)
    if client.disabled():
        client.close()
        raise HTTPException(status_code=404, detail="feature disabled: learn_api")
    return client


def _groups(payload: Any) -> dict[str, str]:
    """Map each group of the platform's topic stats to its status; 502 when the shape is wrong."""
    raw = payload.get("groups") if isinstance(payload, dict) else None
    if not isinstance(raw, dict):
        raise HTTPException(status_code=502, detail="learn topic stats have no groups object")
    statuses: dict[str, str] = {}
    for name, group in raw.items():
        items = group.get("items") if isinstance(group, dict) else None
        counts = [_count(items, key) for key in COUNT_KEYS]
        if any(c is None for c in counts):
            raise HTTPException(status_code=502, detail="learn topic stats group has no counts")
        total, unseen, _learning, mature = (int(c) for c in counts if c is not None)
        statuses[str(name)] = map_group(total, unseen, mature)
    return statuses


def _count(items: Any, key: str) -> int | None:
    value = items.get(key) if isinstance(items, dict) else None
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _upstream_error(exc: LearnError) -> HTTPException:
    if isinstance(exc, NotFound):
        return HTTPException(status_code=404, detail="learn course not found")
    if isinstance(exc, NetworkError):
        return HTTPException(status_code=504, detail="learn platform did not answer")
    if isinstance(exc, UpstreamError) and exc.status in PASS_THROUGH:
        return HTTPException(status_code=exc.status, detail="learn platform error")
    return HTTPException(status_code=502, detail="learn platform error")


@router.get(
    "/courses/{course}/topic-stats",
    responses={
        404: {
            "description": "learn integration off (`[learn_api] base_url` empty), user has no "
            "learn identity, or learn course not found"
        },
        504: {"description": "learn platform did not answer"},
        502: {"description": "other learn failure or a bad payload shape"},
    },
)
def topic_stats(
    course: str, ctx: Caller, conn: Conn, cfg: Annotated[Config, Depends(get_cfg)]
) -> dict[str, dict[str, str]]:
    with _client(cfg) as client:
        sub = get_sub(conn, ctx.user_id)
        if sub is None:
            raise HTTPException(status_code=404, detail="user has no learn identity")
        try:
            payload = client.topic_stats(course, sub)
        except LearnError as exc:
            raise _upstream_error(exc) from exc
        return {"groups": _groups(payload)}
