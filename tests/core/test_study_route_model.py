"""Study answer routes answer 503 when the study_quick model chain is missing; the helper holds the mapping."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.api.routes.study_support import grading_model_or_503
from kata_core.config import Config
from kata_core.study.asks import STUDY_QUICK
from support.oidc import FakeOidcValidator, bearer_and_user
from support.scratch_db import ScratchDatabase

MISSING_CHAIN_DETAIL = "study grading chain not configured"


def _config_without_study_quick(cfg: Config) -> Config:
    """A copy of `cfg` whose model_chains lack the study_quick chain."""
    sections = {name: dict(values) for name, values in cfg.sections.items()}
    sections["model_chains"] = {
        name: value for name, value in sections["model_chains"].items() if name != STUDY_QUICK
    }
    return Config(sections=sections)


@pytest.fixture
def client_without_chain(db: ScratchDatabase, cfg: Config) -> Iterator[TestClient]:
    """HTTP client on an app whose config has no study_quick chain; requests use the test database."""
    app = create_app(_config_without_study_quick(cfg))

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    with TestClient(app) as http:
        yield http


def test_helper_raises_503_when_chain_missing(cfg: Config) -> None:
    with pytest.raises(HTTPException) as excinfo:
        grading_model_or_503(_config_without_study_quick(cfg))

    assert excinfo.value.status_code == 503
    assert excinfo.value.detail == MISSING_CHAIN_DETAIL


def test_daily_answer_answers_503_when_chain_missing(
    client_without_chain: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")

    response = client_without_chain.post(
        "/v1/study/daily/items/1/answer", json={"answer": "a"}, headers=headers
    )

    assert response.status_code == 503
    assert response.json() == {"detail": MISSING_CHAIN_DETAIL}


def test_quiz_answer_answers_503_when_chain_missing(
    client_without_chain: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")

    response = client_without_chain.post(
        "/v1/study/quizzes/1/items/1/answer", json={"answer": "a"}, headers=headers
    )

    assert response.status_code == 503
    assert response.json() == {"detail": MISSING_CHAIN_DETAIL}
