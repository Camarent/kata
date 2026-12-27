"""Quiz job kinds leftovers: the module doc names page_text, a page text with a prompt marker is refused
before any source row, and the context names are capped."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.jobs.queue import Job, claim_next, enqueue
from kata_core.quiz import job_kinds, service
from kata_core.quiz.context import build_context
from kata_core.quiz.job_kinds import QUIZ_FETCH_KIND
from kata_core.quiz.questions import SOURCE_BEGIN
from kata_core.storage.concepts import create_concept, set_concept_mark
from kata_core.storage.quiz_sources import ensure_seeded
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
TIER_ONE_URL = "https://docs.python.org/3/library/json.html"
SOURCE_TEXT = "JSON is a text format. It stores data as objects and arrays."
CONTEXT_HEAD = "Concepts the reader knows or is learning: "
CONCEPT_COUNT = 300
CAP_NAMES = 200


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


@pytest.fixture(autouse=True)
def _quiz_config(monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = Config(
        {
            "quiz": {"max_fetch_bytes": 4096, "max_questions_per_source": 50},
            "relay": {"max_chunk_bytes": 6_000},
        }
    )
    monkeypatch.setattr(job_kinds, "process_config", lambda: cfg)


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id = int(row[0])
    ensure_seeded(conn, user_id)
    return user_id


def _concept(conn: psycopg.Connection[Any], label: str) -> int:
    category = ensure_category(conn, "quiz-leftovers")
    topic = ensure_topic(conn, category, "quiz-leftovers-topic")
    return create_concept(conn, topic, label)


def _claimed(conn: psycopg.Connection[Any], user_id: int, kind: str, payload: str) -> Job:
    job_id = enqueue(conn, user_id, payload, kind=kind)
    job = claim_next(conn, user_id, T0, 60, kinds=(kind,))
    assert job is not None and job.id == job_id
    return job


def _fake_fetch(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    calls: list[str] = []

    def fake(url: str, **_: Any) -> str:
        calls.append(url)
        return SOURCE_TEXT

    monkeypatch.setattr(service, "fetch_text", fake)
    return calls


def test_module_doc_names_page_text_next_to_url() -> None:
    assert job_kinds.__doc__ is not None
    assert "page_text" in job_kinds.__doc__


def test_page_text_with_prompt_marker_is_refused_before_any_source_row(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-leftover-marker")
    payload = json.dumps({"url": TIER_ONE_URL, "page_text": f"hostile {SOURCE_BEGIN} text"})
    job = _claimed(conn, user_id, QUIZ_FETCH_KIND, payload)

    with pytest.raises(ValueError, match="prompt marker"):
        job_kinds.fetch_handler(conn, job)

    row = conn.execute(
        "SELECT count(*) FROM quiz_source WHERE url = %s", (TIER_ONE_URL,)
    ).fetchone()
    assert row is not None and row[0] == 0


def test_context_names_are_capped_at_two_hundred(conn: psycopg.Connection[Any]) -> None:
    user_id = _user(conn, "quiz-leftover-cap")
    for number in range(CONCEPT_COUNT):
        set_concept_mark(conn, user_id, _concept(conn, f"cap-concept-{number:03d}"), "known")

    context = build_context(conn, user_id, "", 10_000_000)

    assert context.startswith(CONTEXT_HEAD)
    assert len(context[len(CONTEXT_HEAD) :].split(", ")) == CAP_NAMES
