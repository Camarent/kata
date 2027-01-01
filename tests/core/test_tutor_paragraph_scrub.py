"""A marked study.ask loses its prompt (the paragraph) when its job ends; other payloads stay."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
from fastapi.testclient import TestClient
from kata_core.jobs.queue import (
    cancel,
    claim_next,
    complete,
    enqueue,
    fail,
    fail_exhausted,
    get_job,
    store_output,
)
from kata_core.study.asks import ASSISTANT, STUDY_ASK_KIND, TUTOR, ask_from_job, queue_ask
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
LEASE_SECONDS = 60
PARAGRAPH = "the learner's own paragraph text"
PROMPT = f"Tutor prompt quoting: {PARAGRAPH}"
# NUL and a lone surrogate: the jsonb cast of a payload raises on them.
DIRTY_PROMPT = f"Tutor prompt with a NUL \x00 and a lone \ud800 quoting: {PARAGRAPH}"
DIRTY_ANSWER = "learner's answer \x00 with \udfff inside"


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def _topic(conn: psycopg.Connection[Any]) -> int:
    row = conn.execute("INSERT INTO categories (name) VALUES ('cat') RETURNING id").fetchone()
    assert row is not None
    category_id = row[0]
    row = conn.execute(
        "INSERT INTO topics (category_id, label) VALUES (%s, 'topic') RETURNING id",
        (category_id,),
    ).fetchone()
    assert row is not None
    topic_id: int = row[0]
    return topic_id


def _marked_ask(conn: psycopg.Connection[Any], user: int) -> int:
    return queue_ask(conn, user, TUTOR, ASSISTANT, PROMPT, {}, scrub_prompt=True)


def _claimed_ask(conn: psycopg.Connection[Any], user: int, job_id: int) -> datetime:
    """Lease the ask and return the lease expiry `claim_next` gave it."""
    job = claim_next(conn, user, T0, LEASE_SECONDS, kinds=(STUDY_ASK_KIND,))
    assert job is not None
    assert job.id == job_id
    assert job.lease_expires_at is not None
    return job.lease_expires_at


def test_complete_empties_prompt_of_marked_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _marked_ask(conn, user)
        lease = _claimed_ask(conn, user, job_id)
        topic = _topic(conn)
        assert store_output(conn, job_id, user, {"reply": "Answer text."}, lease) is not None

        assert complete(conn, job_id, user, topic, lease)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "done"
        assert PARAGRAPH not in job.payload
        assert ask_from_job(job).prompt == ""
        # The reply is still on the job: the conversation dispatch reads it from the output.
        assert job.output == {"reply": "Answer text."}


def test_fail_empties_prompt_of_marked_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _marked_ask(conn, user)
        lease = _claimed_ask(conn, user, job_id)

        assert fail(conn, job_id, user, lease)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "failed"
        assert PARAGRAPH not in job.payload


def test_fail_exhausted_empties_prompt_of_marked_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _marked_ask(conn, user)
        _claimed_ask(conn, user, job_id)
        expired = T0 + timedelta(seconds=LEASE_SECONDS + 1)

        fail_exhausted(conn, user, (STUDY_ASK_KIND,), expired, max_attempts=1)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "failed"
        assert PARAGRAPH not in job.payload


def test_cancel_empties_prompt_of_queued_marked_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _marked_ask(conn, user)

        assert cancel(conn, job_id, user)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "failed"
        assert PARAGRAPH not in job.payload


def test_cancel_empties_prompt_of_leased_marked_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _marked_ask(conn, user)
        _claimed_ask(conn, user, job_id)

        assert cancel(conn, job_id, user)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "failed"
        assert PARAGRAPH not in job.payload


def test_queued_marked_ask_keeps_its_prompt(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _marked_ask(conn, user)
        _claimed_ask(conn, user, job_id)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "leased"
        assert ask_from_job(job).prompt == PROMPT


def test_retry_after_expired_lease_gets_full_prompt(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _marked_ask(conn, user)
        _claimed_ask(conn, user, job_id)

        retry = claim_next(
            conn,
            user,
            T0 + timedelta(seconds=LEASE_SECONDS + 1),
            LEASE_SECONDS,
            kinds=(STUDY_ASK_KIND,),
        )

        assert retry is not None
        assert retry.id == job_id
        assert ask_from_job(retry).prompt == PROMPT


def test_unmarked_ask_payload_kept_byte_for_byte(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        prompt = "A prompt without a paragraph."
        payload = json.dumps(
            {"task_class": TUTOR, "purpose": ASSISTANT, "prompt": prompt, "ref_ids": {}}
        )
        done_id = enqueue(conn, user, payload, kind=STUDY_ASK_KIND)
        failed_id = enqueue(conn, user, payload, kind=STUDY_ASK_KIND)
        cancelled_id = enqueue(conn, user, payload, kind=STUDY_ASK_KIND)

        done_lease = _claimed_ask(conn, user, done_id)
        assert complete(conn, done_id, user, _topic(conn), done_lease)
        failed_lease = _claimed_ask(conn, user, failed_id)
        assert fail(conn, failed_id, user, failed_lease)
        assert cancel(conn, cancelled_id, user)

        for job_id in (done_id, failed_id, cancelled_id):
            job = get_job(conn, job_id, user)
            assert job is not None
            assert job.payload == payload


def test_other_kind_payload_that_is_not_json_kept_byte_for_byte(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        payload = "tag this: not JSON, and it says " + '"scrub_prompt": true'
        job_id = enqueue(conn, user, payload)

        assert cancel(conn, job_id, user)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.kind == "tag"
        assert job.payload == payload


def _dirty_marked_ask(conn: psycopg.Connection[Any], user: int) -> int:
    return queue_ask(
        conn, user, TUTOR, ASSISTANT, DIRTY_PROMPT, {}, answer=DIRTY_ANSWER, scrub_prompt=True
    )


def test_complete_of_dirty_marked_ask_empties_prompt(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _dirty_marked_ask(conn, user)
        lease = _claimed_ask(conn, user, job_id)
        assert store_output(conn, job_id, user, {"reply": "Answer text."}, lease) is not None

        assert complete(conn, job_id, user, _topic(conn), lease)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "done"
        assert ask_from_job(job).prompt == ""


def test_fail_of_dirty_marked_ask_empties_prompt(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _dirty_marked_ask(conn, user)
        lease = _claimed_ask(conn, user, job_id)

        assert fail(conn, job_id, user, lease)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "failed"
        assert ask_from_job(job).prompt == ""


def test_fail_exhausted_of_dirty_marked_ask_empties_prompt(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _dirty_marked_ask(conn, user)
        _claimed_ask(conn, user, job_id)
        expired = T0 + timedelta(seconds=LEASE_SECONDS + 1)

        fail_exhausted(conn, user, (STUDY_ASK_KIND,), expired, max_attempts=1)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "failed"
        assert ask_from_job(job).prompt == ""


def test_cancel_of_queued_dirty_marked_ask_empties_prompt(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _dirty_marked_ask(conn, user)

        assert cancel(conn, job_id, user)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "failed"
        assert ask_from_job(job).prompt == ""


def test_cancel_of_leased_dirty_marked_ask_empties_prompt(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _dirty_marked_ask(conn, user)
        _claimed_ask(conn, user, job_id)

        assert cancel(conn, job_id, user)

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.status == "failed"
        assert ask_from_job(job).prompt == ""


def test_paragraph_with_nul_and_lone_surrogate_answers_200_and_job_completes(
    client: TestClient, db: ScratchDatabase
) -> None:
    user, headers = bearer_and_user(db, "alice")
    started = client.post(
        "/v1/study/assistant/conversations", json={"mode": "assistant"}, headers=headers
    )
    assert started.status_code == 201
    conversation_id = started.json()["id"]

    # json.dumps escapes the lone surrogate as ASCII, so the client can send it (httpx cannot encode it).
    body = {"text": "what is a lease?", "paragraph": "para \u0000 with a lone \ud800 inside"}
    posted = client.post(
        f"/v1/study/assistant/conversations/{conversation_id}/turns",
        content=json.dumps(body).encode("ascii"),
        headers={**headers, "content-type": "application/json"},
    )
    assert posted.status_code == 200
    ask_id = posted.json()["turns"][-1]["ask_id"]
    assert ask_id is not None

    with db.connect() as conn:
        now = datetime.now(UTC)
        job = claim_next(conn, user, now, LEASE_SECONDS, kinds=(STUDY_ASK_KIND,))
        assert job is not None
        assert job.id == ask_id
        assert job.lease_expires_at is not None
        assert (
            store_output(conn, job.id, user, {"reply": "Answer text."}, job.lease_expires_at)
            is not None
        )
        assert complete(conn, job.id, user, _topic(conn), job.lease_expires_at)

        tag_id = enqueue(conn, user, "a tag job waiting behind the ask")
        next_job = claim_next(conn, user, now, LEASE_SECONDS)
        assert next_job is not None
        assert next_job.id == tag_id
