"""Summary and joke replies: full JSON and status, pinned before the response models are typed.

Against a real migrated Postgres. Each reply is compared whole: no key is left unchecked.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import replace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.api.routes.jobs import EnqueueResponse
from kata_core.api.routes.jokes import JokeOut
from kata_core.api.routes.summary import SummaryDoneOut
from kata_core.config import Config
from kata_core.jokes import sources
from kata_core.jokes.sources import JOKE_SOURCES
from kata_core.storage.jokes import put_joke
from kata_core.storage.page_summary import put_summary
from kata_core.summary.service import text_sha256
from pydantic import ConfigDict
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

PAGE_URL = "https://example.com/article"
PAGE_TEXT = "Python is a language. It reads well."
SUMMARY = "Python is a readable language."
JOKE = "Why did the chicken cross the road? To get to the other side."
JOKEAPI = JOKE_SOURCES[0]


class StrictSummaryDone(SummaryDoneOut):
    """Test-only copy of the summary 200 model: any extra key fails."""

    model_config = ConfigDict(extra="forbid")


class StrictEnqueued(EnqueueResponse):
    """Test-only copy of the summary 202 model: any extra key fails."""

    model_config = ConfigDict(extra="forbid")


class StrictJoke(JokeOut):
    """Test-only copy of the joke 200 model: any extra key fails."""

    model_config = ConfigDict(extra="forbid")


def _token_for(db: ScratchDatabase, name: str) -> dict[str, str]:
    """Create user `name`, sign in the user, return the bearer header for it."""
    return bearer_for(db, name)


def _jobs_ids(db: ScratchDatabase) -> list[int]:
    with db.connect() as conn:
        rows = conn.execute("SELECT id FROM jobs WHERE kind LIKE 'page.%' ORDER BY id").fetchall()
    return [int(r[0]) for r in rows]


def _store_summary(db: ScratchDatabase) -> None:
    """Cache one summary for (PAGE_URL, hash of PAGE_TEXT), as the output hook does."""
    with db.connect() as conn:
        put_summary(conn, PAGE_URL, text_sha256(PAGE_TEXT), SUMMARY)


def _jokes_cfg(cfg: Config) -> Config:
    """The session config with [jokes] enabled and only the first source listed."""
    jokes: dict[str, Any] = {
        "enabled": True,
        "sources": JOKEAPI.id,
        "timeout_seconds": 10,
        "max_response_bytes": 16384,
        "max_joke_chars": 300,
        "cache_size": 50,
        "refill_interval_seconds": 7200,
    }
    return Config({**cfg.sections, "jokes": jokes})


def _set_jokes(client: TestClient, cfg: Config) -> None:
    """Point the app at the session config with [jokes] enabled."""
    state: Any = client.app.state  # FastAPI's State accepts any attribute; typed Any for the set
    state.cfg = _jokes_cfg(cfg)


def _cache_joke(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        put_joke(conn, JOKEAPI.id, JOKE)


@pytest.fixture
def emptiest_source(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """The joke source table with the first source's licence URL empty: the emptiest value it allows."""
    monkeypatch.setattr(sources, "JOKE_SOURCES", (replace(JOKEAPI, licence_url=""),))
    yield


def test_summary_200_reply_is_exactly_status_and_summary(
    client: TestClient, db: ScratchDatabase
) -> None:
    a = _token_for(db, "ana")
    client.post("/summary", json={"url": PAGE_URL, "text": PAGE_TEXT}, headers=a)
    _store_summary(db)
    resp = client.post("/summary", json={"url": PAGE_URL, "text": PAGE_TEXT}, headers=a)
    assert resp.status_code == 200
    assert resp.json() == {"status": "done", "summary": SUMMARY}


def test_summary_202_reply_is_exactly_the_job_id(client: TestClient, db: ScratchDatabase) -> None:
    a = _token_for(db, "ana")
    resp = client.post("/summary", json={"url": PAGE_URL, "text": PAGE_TEXT}, headers=a)
    assert resp.status_code == 202
    job_ids = _jobs_ids(db)
    assert len(job_ids) == 1
    assert resp.json() == {"id": job_ids[0]}


def test_joke_200_with_licence_url_is_exactly_the_joke_fields(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(db, "ana")
    _set_jokes(client, cfg)
    _cache_joke(db)
    resp = client.get("/jokes/next", headers=a)
    assert resp.status_code == 200
    assert resp.json() == {
        "text": JOKE,
        "source_id": JOKEAPI.id,
        "attribution": JOKEAPI.attribution,
        "licence_name": JOKEAPI.licence_name,
        "licence_url": JOKEAPI.licence_url,
    }


def test_joke_200_with_emptiest_licence_url_returns_the_empty_string(
    client: TestClient, db: ScratchDatabase, cfg: Config, emptiest_source: None
) -> None:
    a = _token_for(db, "ana")
    _set_jokes(client, cfg)
    _cache_joke(db)
    resp = client.get("/jokes/next", headers=a)
    assert resp.status_code == 200
    assert resp.json() == {
        "text": JOKE,
        "source_id": JOKEAPI.id,
        "attribution": JOKEAPI.attribution,
        "licence_name": JOKEAPI.licence_name,
        "licence_url": "",
    }


def test_real_replies_validate_against_strict_copies(
    client: TestClient, db: ScratchDatabase, cfg: Config, emptiest_source: None
) -> None:
    a = _token_for(db, "ana")
    queued = client.post("/summary", json={"url": PAGE_URL, "text": PAGE_TEXT}, headers=a)
    assert queued.status_code == 202
    assert StrictEnqueued.model_validate(queued.json()).model_dump() == queued.json()
    _store_summary(db)
    done = client.post("/summary", json={"url": PAGE_URL, "text": PAGE_TEXT}, headers=a)
    assert done.status_code == 200
    assert StrictSummaryDone.model_validate(done.json()).model_dump() == done.json()
    _set_jokes(client, cfg)
    _cache_joke(db)
    joke = client.get("/jokes/next", headers=a)
    assert joke.status_code == 200
    assert StrictJoke.model_validate(joke.json()).model_dump() == joke.json()


def test_2xx_schemas_of_both_operations_are_not_empty(client: TestClient) -> None:
    schema: dict[str, Any] = client.app.openapi()
    summary_responses = schema["paths"]["/summary"]["post"]["responses"]
    for code in ("200", "202"):
        assert summary_responses[code].get("content"), code
    joke_responses = schema["paths"]["/jokes/next"]["get"]["responses"]
    assert joke_responses["200"].get("content"), "200"
