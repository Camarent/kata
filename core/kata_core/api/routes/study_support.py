"""Helpers shared by the study routes."""

from __future__ import annotations

from fastapi import HTTPException

from kata_core.config import Config
from kata_core.model_routing import RoutingError
from kata_core.study.grading import grading_model


def grading_model_or_503(cfg: Config) -> str:
    """The grading engine's name for the model path. 503 when the study_quick chain is missing.

    Checked on every answer, exact ones included: grading needs the chain configured, and a quiz
    must not queue a grade ask with no engine name.
    """
    try:
        return grading_model(cfg)
    except RoutingError as exc:
        raise HTTPException(status_code=503, detail="study grading chain not configured") from exc
