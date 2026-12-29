"""Calibration routes: start a probe run, read the next probe, answer it.

The run lives in the study store; the client holds only its id. The user id always comes from
`current_user`, and a run id that is not one of the caller's calibration runs is refused with 404.
The question cap and minute cap come from `[study]` in the config on every request, never from the
client. An answer past the cap, or to a run that has ended, is refused with 409. When a run ends,
its result is written to the known store and the response lists the concepts written.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user, get_cfg
from kata_core.auth.service import UserContext
from kata_core.config import Config
from kata_core.graph import identity
from kata_core.graph.reads import concept_detail
from kata_core.study.calibration import (
    CalibrationRefused,
    ProbeState,
    StoredRun,
    chain_for,
    create_run,
    finish_probe,
    load_requires,
    next_probe,
    read_run,
    record_answer,
    save_run,
    start_probe,
)

router = APIRouter(prefix="/study/calibration")

Caller = Annotated[UserContext, Depends(current_user)]
Cfg = Annotated[Config, Depends(get_cfg)]


class StartIn(BaseModel):
    concept_id: int = Field(gt=0)


class AnswerIn(BaseModel):
    correct: bool


class CalibrationOut(BaseModel):
    run_id: int
    probe: int | None
    probe_name: str | None = None
    done: bool
    asked: int
    written: list[int] = []
    written_names: list[str] = []
    detail: str | None = None


@router.post(
    "",
    status_code=201,
    responses={404: {"description": "no concept with this id"}},
)
def start_calibration(body: StartIn, ctx: Caller, conn: Conn, cfg: Cfg) -> CalibrationOut:
    """Start a run over the concept's requires chain; return the run id and the first probe."""
    if not identity.concept_exists(conn, ctx.user_id, body.concept_id):
        raise HTTPException(status_code=404, detail=f"no concept with id {body.concept_id}")
    now = datetime.now(UTC)
    canonical = identity.canonical_id(conn, ctx.user_id, body.concept_id)
    chain = chain_for(canonical, load_requires(conn, ctx.user_id, canonical))
    max_questions, max_minutes = _caps(cfg)
    state = start_probe(
        user_id=ctx.user_id,
        chain=chain,
        max_questions=max_questions,
        max_minutes=max_minutes,
        started_at=now,
    )
    run_id = create_run(conn, state)
    probe = next_probe(state, now)
    if probe is None:
        return _close(conn, run_id, state)
    return _probe_out(conn, ctx.user_id, run_id, probe, asked=0)


@router.post(
    "/{run_id}/next",
    responses={404: {"description": "no calibration run with this id for the caller"}},
)
def next_calibration_probe(run_id: int, ctx: Caller, conn: Conn, cfg: Cfg) -> CalibrationOut:
    """Return the next concept to ask, or `probe: null` when the run is over. A run that is over
    is closed here and its result written."""
    run = _owned_run(conn, ctx, run_id, cfg)
    if run.ended:
        return CalibrationOut(run_id=run_id, probe=None, done=True, asked=run.state.asked)
    probe = next_probe(run.state, datetime.now(UTC))
    if probe is not None:
        return _probe_out(conn, ctx.user_id, run_id, probe, asked=run.state.asked)
    return _close(conn, run_id, run.state)


@router.post(
    "/{run_id}/answer",
    responses={
        404: {"description": "no calibration run with this id for the caller"},
        409: {
            "description": "the run has ended, or the question cap, the minute cap or a closed "
            "bracket refuses the answer"
        },
    },
)
def answer_calibration(
    run_id: int, body: AnswerIn, ctx: Caller, conn: Conn, cfg: Cfg, response: Response
) -> CalibrationOut:
    """Record one answer; when the run ends, write its result to the known store.

    An answer refused because the run is over still closes an open run and writes its result. The
    close is returned with status 409 rather than raised, because an HTTPException rolls it back.
    """
    run = _owned_run(conn, ctx, run_id, cfg)
    if run.ended:
        raise HTTPException(status_code=409, detail="the calibration run has ended")
    now = datetime.now(UTC)
    try:
        after = record_answer(run.state, body.correct, now)
    except CalibrationRefused as err:
        response.status_code = 409
        closed = _close(conn, run_id, run.state)
        return closed.model_copy(update={"detail": str(err)})
    probe = next_probe(after, now)
    if probe is not None:
        save_run(conn, run_id, after, ended=False)
        return _probe_out(conn, ctx.user_id, run_id, probe, asked=after.asked)
    return _close(conn, run_id, after)


def _caps(cfg: Config) -> tuple[int, int]:
    return (
        int(cfg.get("study", "calibration_max_questions")),
        int(cfg.get("study", "calibration_minutes")),
    )


def _owned_run(
    conn: psycopg.Connection[Any], ctx: UserContext, run_id: int, cfg: Config
) -> StoredRun:
    max_questions, max_minutes = _caps(cfg)
    run = read_run(
        conn,
        ctx.user_id,
        run_id,
        max_questions=max_questions,
        max_minutes=max_minutes,
        for_update=True,
    )
    if run is None:
        raise HTTPException(status_code=404, detail=f"no calibration run {run_id} for the caller")
    return run


def _concept_name(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> str | None:
    """The concept's name when the graph read would show the concept to this user, else None."""
    detail = concept_detail(conn, user_id, concept_id)
    return None if detail is None else str(detail["name"])


def _probe_out(
    conn: psycopg.Connection[Any], user_id: int, run_id: int, probe: int, asked: int
) -> CalibrationOut:
    return CalibrationOut(
        run_id=run_id,
        probe=probe,
        probe_name=_concept_name(conn, user_id, probe),
        done=False,
        asked=asked,
    )


def _close(conn: psycopg.Connection[Any], run_id: int, state: ProbeState) -> CalibrationOut:
    save_run(conn, run_id, state, ended=True)
    written = finish_probe(conn, state)
    written_names = [
        name
        for name in (_concept_name(conn, state.user_id, concept_id) for concept_id in written)
        if name is not None
    ]
    return CalibrationOut(
        run_id=run_id,
        probe=None,
        done=True,
        asked=state.asked,
        written=written,
        written_names=written_names,
    )
