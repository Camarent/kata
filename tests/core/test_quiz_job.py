"""Quiz job kinds: allowlist before fetch, source stored with tier and licence, model input, bad reply (M22)."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core import __version__
from kata_core.config import Config
from kata_core.jobs.queue import Job, claim_next, enqueue, get_job
from kata_core.jobs.runner import load_registry
from kata_core.quiz import job_kinds, service
from kata_core.quiz.allowlist import Tier, exams_allowed
from kata_core.quiz.fetch import QuizFetchError
from kata_core.quiz.job_kinds import QUIZ_FETCH_KIND, QUIZ_GENERATE_KIND
from kata_core.quiz.questions import SOURCE_BEGIN, build_prompt
from kata_core.storage.quiz_sources import (
    REMOVED,
    TRUSTED,
    ensure_seeded,
    list_source_rows,
    request_pending,
    set_source_status,
)
from kata_core.storage.users import create_user
from kata_core.text_fit import json_bytes
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
TIER_ONE_URL = "https://docs.python.org/3/library/json.html"
TIER_TWO_URL = "https://en.wikipedia.org/wiki/JSON"
USER_URL = "https://notes.example.test/json"
SOURCE_TEXT = "JSON is a text format. It stores data as objects and arrays."
CONTACT = "ops-team@example.invalid"
# Relay chunk the quiz tests run with; the prompt of every generate payload must fit it.
CHUNK_BYTES = 6_000
# Far over the chunk; it starts with SOURCE_TEXT so GOOD_REPLY still quotes text the model sees.
BIG_SOURCE = SOURCE_TEXT + " " + "Filler words repeat here. " * 400
QUESTION = "What is JSON?"
GOOD_REPLY = json.dumps(
    {
        "questions": [
            {
                "question": QUESTION,
                "choices": ["A text format", "A compiler", "A database", "A browser"],
                "answer_index": 0,
                "quote": "JSON is a text format",
            }
        ]
    }
)


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


@pytest.fixture(autouse=True)
def _quiz_config(monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = Config(
        {
            "quiz": {"max_fetch_bytes": 4096, "max_questions_per_source": 50, "fetch_contact": ""},
            "relay": {"max_chunk_bytes": CHUNK_BYTES},
        }
    )
    monkeypatch.setattr(job_kinds, "process_config", lambda: cfg)


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    user_id = create_user(conn, name)
    ensure_seeded(conn, user_id)
    return user_id


def _source_id(conn: psycopg.Connection[Any], user_id: int, host: str) -> int:
    return next(row_id for row_id, source in list_source_rows(conn, user_id) if source.host == host)


def _trust(conn: psycopg.Connection[Any], user_id: int, host: str) -> None:
    request_pending(conn, user_id, host)
    set_source_status(conn, user_id, _source_id(conn, user_id, host), TRUSTED)


def _fake_fetch(monkeypatch: pytest.MonkeyPatch, text: str = SOURCE_TEXT) -> list[str]:
    calls: list[str] = []

    def fake(url: str, **_: Any) -> str:
        calls.append(url)
        return text

    monkeypatch.setattr(service, "fetch_text", fake)
    return calls


def _claimed(conn: psycopg.Connection[Any], user_id: int, kind: str, payload: str) -> Job:
    job_id = enqueue(conn, user_id, payload, kind=kind)
    job = claim_next(conn, user_id, T0, 60, kinds=(kind,))
    assert job is not None and job.id == job_id
    return job


def _queued_generate(conn: psycopg.Connection[Any], user_id: int) -> Job:
    row = conn.execute(
        "SELECT id FROM jobs WHERE user_id = %s AND kind = %s ORDER BY id DESC LIMIT 1",
        (user_id, QUIZ_GENERATE_KIND),
    ).fetchone()
    assert row is not None
    job = claim_next(conn, user_id, T0, 60, kinds=(QUIZ_GENERATE_KIND,))
    assert job is not None and job.id == row[0]
    return job


def _source_row(conn: psycopg.Connection[Any], url: str) -> tuple[int, str]:
    row = conn.execute("SELECT tier, licence FROM quiz_source WHERE url = %s", (url,)).fetchone()
    assert row is not None
    return int(row[0]), str(row[1])


def test_registry_maps_quiz_kinds_to_handler_and_hook() -> None:
    registry = load_registry()
    assert registry.handlers[QUIZ_FETCH_KIND] is job_kinds.fetch_handler
    assert registry.output_hooks[QUIZ_GENERATE_KIND] is job_kinds.generate_output_hook


def test_url_off_allowlist_fails_before_any_fetch(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-off-list")
    job = _claimed(
        conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": "https://evil.example.test/"})
    )
    with pytest.raises(ValueError, match="allowlist"):
        job_kinds.fetch_handler(conn, job)
    assert calls == []


def test_fetch_stores_tier_one_source_with_licence_and_queues_generate(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-tier-one")
    job = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    job_kinds.fetch_handler(conn, job)
    assert calls == [TIER_ONE_URL]
    tier, licence = _source_row(conn, TIER_ONE_URL)
    assert tier == 1
    assert "Python Software Foundation License" in licence
    assert exams_allowed(Tier(tier))
    queued = _queued_generate(conn, user_id)
    payload = json.loads(queued.payload)
    assert payload["text"] == SOURCE_TEXT


def test_tier_two_source_stored_as_tier_two_and_no_exam(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-tier-two")
    job = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_TWO_URL}))
    job_kinds.fetch_handler(conn, job)
    tier, licence = _source_row(conn, TIER_TWO_URL)
    assert tier == 2
    assert "CC BY-SA 4.0" in licence
    assert not exams_allowed(Tier(tier))


@pytest.mark.parametrize("change", ["removed", "pending"])
def test_host_not_trusted_for_this_user_is_refused_before_any_fetch(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    calls = _fake_fetch(monkeypatch)
    user_id = _user(conn, f"quiz-{change}-host")
    if change == "removed":
        _trust(conn, user_id, "notes.example.test")
        set_source_status(conn, user_id, _source_id(conn, user_id, "notes.example.test"), REMOVED)
    else:
        request_pending(conn, user_id, "notes.example.test")
    job = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": USER_URL}))
    with pytest.raises(ValueError, match="allowlist"):
        job_kinds.fetch_handler(conn, job)
    assert calls == []


def test_http_url_is_refused_before_any_fetch(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-http-url")
    job = _claimed(
        conn,
        user_id,
        QUIZ_FETCH_KIND,
        json.dumps({"url": "http://docs.python.org/3/library/json.html"}),
    )
    with pytest.raises(ValueError, match="allowlist"):
        job_kinds.fetch_handler(conn, job)
    assert calls == []


def test_trusted_added_host_is_stored_as_tier_two_with_no_licence_recorded(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-added-host")
    _trust(conn, user_id, "notes.example.test")
    job = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": USER_URL}))
    job_kinds.fetch_handler(conn, job)
    assert calls == [USER_URL]
    tier, licence = _source_row(conn, USER_URL)
    assert tier == 2
    assert licence == service.LICENCE_NOT_RECORDED


def test_added_host_row_licence_is_stored_on_the_source(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-added-licence")
    conn.execute(
        "INSERT INTO quiz_allowed_source (user_id, host, tier, status, licence_name, licence_url) "
        "VALUES (%s, %s, %s, %s, %s, %s)",
        (
            user_id,
            "notes.example.test",
            2,
            "trusted",
            "CC0 1.0",
            "https://creativecommons.org/publicdomain/zero/1.0/",
        ),
    )
    job = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": USER_URL}))
    job_kinds.fetch_handler(conn, job)
    tier, licence = _source_row(conn, USER_URL)
    assert tier == 2
    assert licence == "CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/)"


def test_fetch_passes_https_only_to_fetch_text(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    schemes: list[object] = []

    def fake(_url: str, **kwargs: Any) -> str:
        schemes.append(kwargs["allowed_schemes"])
        return SOURCE_TEXT

    monkeypatch.setattr(service, "fetch_text", fake)
    user_id = _user(conn, "quiz-https-only")
    job = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    job_kinds.fetch_handler(conn, job)
    assert schemes == [frozenset({"https"})]


def test_fetch_contact_from_config_reaches_the_user_agent(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = Config(
        {
            "quiz": {"max_fetch_bytes": 4096, "fetch_contact": CONTACT},
            "relay": {"max_chunk_bytes": CHUNK_BYTES},
        }
    )
    monkeypatch.setattr(job_kinds, "process_config", lambda: cfg)
    user_agents: list[str] = []

    def fake(_url: str, **kwargs: Any) -> str:
        user_agents.append(kwargs["headers"]["User-Agent"])
        return SOURCE_TEXT

    monkeypatch.setattr(service, "fetch_text", fake)
    user_id = _user(conn, "quiz-contact")
    job = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    job_kinds.fetch_handler(conn, job)
    assert user_agents == [f"kata/{__version__} ({CONTACT})"]


def test_fetch_error_stores_nothing(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(_url: str, **_: Any) -> str:
        raise QuizFetchError("redirects are not followed")

    monkeypatch.setattr(service, "fetch_text", refuse)
    user_id = _user(conn, "quiz-refused")
    job = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    with pytest.raises(QuizFetchError):
        job_kinds.fetch_handler(conn, job)
    row = conn.execute(
        "SELECT count(*) FROM quiz_source WHERE url = %s", (TIER_ONE_URL,)
    ).fetchone()
    assert row is not None and row[0] == 0


def _generate_job(payload: str, user_id: int) -> Job:
    return Job(
        id=1,
        user_id=user_id,
        payload=payload,
        status="leased",
        lease_expires_at=T0,
        attempts=1,
        result_topic_id=None,
        kind=QUIZ_GENERATE_KIND,
        output=None,
    )


def test_generate_payload_carries_only_marked_source_prompt() -> None:
    payload = json.loads(service.generate_payload(7, SOURCE_TEXT, chunk_bytes=CHUNK_BYTES))
    assert payload["prompt"] == build_prompt(SOURCE_TEXT)
    assert SOURCE_TEXT in payload["prompt"]
    assert SOURCE_BEGIN in payload["prompt"]
    for leaked in ("source_id", "user_id", "concept", "keys"):
        assert leaked not in payload["prompt"]


def test_generate_payload_reply_round_trip_caches_questions(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-round-trip")
    fetch = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    job_kinds.fetch_handler(conn, fetch)
    source = conn.execute("SELECT id FROM quiz_source WHERE url = %s", (TIER_ONE_URL,)).fetchone()
    assert source is not None
    job = _generate_job(
        service.generate_payload(source[0], SOURCE_TEXT, chunk_bytes=CHUNK_BYTES), user_id
    )
    job_kinds.generate_output_hook(conn, job, {"raw": GOOD_REPLY})
    row = conn.execute("SELECT count(*) FROM quiz_question").fetchone()
    assert row is not None and row[0] == 1


def test_payload_text_not_matching_stored_source_is_refused(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-forged-text")
    fetch = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    job_kinds.fetch_handler(conn, fetch)
    source = conn.execute("SELECT id FROM quiz_source WHERE url = %s", (TIER_ONE_URL,)).fetchone()
    assert source is not None
    forged = service.generate_payload(source[0], SOURCE_TEXT + " forged", chunk_bytes=CHUNK_BYTES)
    job = _generate_job(forged, user_id)
    with pytest.raises(ValueError, match="does not match"):
        job_kinds.generate_output_hook(conn, job, {"raw": GOOD_REPLY})
    row = conn.execute("SELECT count(*) FROM quiz_question").fetchone()
    assert row is not None and row[0] == 0


def test_generate_payload_prompt_fits_the_relay_chunk_for_a_source_far_over_budget() -> None:
    payload = json.loads(service.generate_payload(7, BIG_SOURCE, "ctx", chunk_bytes=CHUNK_BYTES))
    assert json_bytes(payload["prompt"]) <= CHUNK_BYTES
    assert payload["text"] and BIG_SOURCE.startswith(payload["text"])


def test_fetch_queues_generate_within_chunk_with_context_under_a_quarter(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_fetch(monkeypatch, BIG_SOURCE)
    user_id = _user(conn, "quiz-big-source")
    fetch = _claimed(
        conn,
        user_id,
        QUIZ_FETCH_KIND,
        json.dumps({"url": TIER_ONE_URL, "page_text": "page words " * 2_000}),
    )
    job_kinds.fetch_handler(conn, fetch)
    payload = json.loads(_queued_generate(conn, user_id).payload)
    assert json_bytes(payload["prompt"]) <= CHUNK_BYTES
    assert json_bytes(payload["context"]) <= CHUNK_BYTES // 4
    assert payload["text"] and BIG_SOURCE.startswith(payload["text"])


def test_reply_quoting_the_cut_source_is_cached(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_fetch(monkeypatch, BIG_SOURCE)
    user_id = _user(conn, "quiz-cut-reply")
    fetch = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    job_kinds.fetch_handler(conn, fetch)
    job = _queued_generate(conn, user_id)
    job_kinds.generate_output_hook(conn, job, {"raw": GOOD_REPLY})
    row = conn.execute("SELECT count(*) FROM quiz_question").fetchone()
    assert row is not None and row[0] == 1


def test_cut_source_is_logged_once_with_sizes_and_no_source_text(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _fake_fetch(monkeypatch, BIG_SOURCE)
    user_id = _user(conn, "quiz-cut-log")
    fetch = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    caplog.set_level(logging.INFO, logger=service.logger.name)
    job_kinds.fetch_handler(conn, fetch)
    records = [record for record in caplog.records if record.name == service.logger.name]
    payload = json.loads(_queued_generate(conn, user_id).payload)
    assert len(records) == 1
    assert BIG_SOURCE not in records[0].getMessage()
    assert records[0].args[1] == json_bytes(payload["text"])
    assert records[0].args[2] == json_bytes(BIG_SOURCE)


def test_good_reply_caches_questions(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-good-reply")
    fetch = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    job_kinds.fetch_handler(conn, fetch)
    job = _queued_generate(conn, user_id)
    job_kinds.generate_output_hook(conn, job, {"raw": GOOD_REPLY})
    row = conn.execute("SELECT count(*) FROM quiz_question").fetchone()
    assert row is not None and row[0] == 1


def test_two_users_asking_for_one_source_each_get_their_own_questions(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_fetch(monkeypatch)
    alice = _user(conn, "quiz-owner-alice")
    bob = _user(conn, "quiz-owner-bob")
    for user_id in (alice, bob):
        fetch = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
        job_kinds.fetch_handler(conn, fetch)
        job_kinds.generate_output_hook(conn, _queued_generate(conn, user_id), {"raw": GOOD_REPLY})
    owners = conn.execute(
        "SELECT owner_user_id FROM quiz_question ORDER BY owner_user_id"
    ).fetchall()
    assert [row[0] for row in owners] == sorted([alice, bob])


@pytest.mark.parametrize(
    "output",
    [
        {"raw": "not json"},
        {"raw": json.dumps({"questions": "nope"})},
        {"raw": json.dumps({"questions": [{"question": QUESTION}]})},
        {
            "raw": json.dumps(
                {
                    "questions": [
                        {
                            "question": QUESTION,
                            "choices": ["a", "b", "c"],
                            "answer_index": 0,
                            "quote": "not in the source",
                        }
                    ]
                }
            )
        },
        {"answer": GOOD_REPLY},
    ],
)
def test_bad_reply_fails_and_stores_nothing(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch, output: dict[str, Any]
) -> None:
    _fake_fetch(monkeypatch)
    user_id = _user(conn, "quiz-bad-reply")
    fetch = _claimed(conn, user_id, QUIZ_FETCH_KIND, json.dumps({"url": TIER_ONE_URL}))
    job_kinds.fetch_handler(conn, fetch)
    job = _queued_generate(conn, user_id)
    with pytest.raises(ValueError):
        job_kinds.generate_output_hook(conn, job, output)
    row = conn.execute("SELECT count(*) FROM quiz_question").fetchone()
    assert row is not None and row[0] == 0
    assert get_job(conn, job.id, user_id) is not None
