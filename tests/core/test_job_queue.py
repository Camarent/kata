"""Tagging job queue against a real Postgres: leases, expiry, ownership."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
from kata_core.jobs.queue import (
    cancel,
    claim_next,
    complete,
    enqueue,
    extend_lease,
    fail,
    get_job,
    store_output,
)
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
LEASE_SECONDS = 60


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


def test_claim_then_reclaim_after_expiry(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = enqueue(conn, user, "tag this")

        first = claim_next(conn, user, T0, LEASE_SECONDS)
        assert first is not None
        assert first.id == job_id
        assert first.status == "leased"
        assert first.attempts == 1
        assert first.lease_expires_at == T0 + timedelta(seconds=LEASE_SECONDS)

        # Lease still live: the job is not handed out a second time.
        assert (
            claim_next(conn, user, T0 + timedelta(seconds=LEASE_SECONDS - 1), LEASE_SECONDS) is None
        )

        # Lease expired: the same job is claimed again with one more attempt.
        again = claim_next(conn, user, T0 + timedelta(seconds=LEASE_SECONDS + 1), LEASE_SECONDS)
        assert again is not None
        assert again.id == job_id
        assert again.attempts == 2


def test_extend_lease_keeps_job_past_its_original_expiry(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = enqueue(conn, user, "tag this")
        assert claim_next(conn, user, T0, LEASE_SECONDS) is not None

        renewed_at = T0 + timedelta(seconds=50)
        expires = extend_lease(conn, job_id, user, renewed_at, LEASE_SECONDS)

        assert expires == renewed_at + timedelta(seconds=LEASE_SECONDS)
        # Past the first expiry, the renewed lease still holds the job: no second lease is handed out.
        assert (
            claim_next(conn, user, T0 + timedelta(seconds=LEASE_SECONDS + 5), LEASE_SECONDS) is None
        )


def test_extend_lease_after_expiry_returns_none(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = enqueue(conn, user, "tag this")
        assert claim_next(conn, user, T0, LEASE_SECONDS) is not None

        late = T0 + timedelta(seconds=LEASE_SECONDS + 1)

        assert extend_lease(conn, job_id, user, late, LEASE_SECONDS) is None
        again = claim_next(conn, user, late, LEASE_SECONDS)
        assert again is not None
        assert again.attempts == 2


def test_extend_lease_on_done_or_foreign_job_changes_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        other = _user(conn, "bob")
        topic_id = _topic(conn)
        job_id = enqueue(conn, owner, "tag this")
        assert claim_next(conn, owner, T0, LEASE_SECONDS) is not None
        now = T0 + timedelta(seconds=10)

        assert extend_lease(conn, job_id, other, now, LEASE_SECONDS) is None
        assert extend_lease(conn, job_id, owner, now, LEASE_SECONDS, lease_expires_at=now) is None
        still = get_job(conn, job_id, owner)
        assert still is not None
        assert still.lease_expires_at == T0 + timedelta(seconds=LEASE_SECONDS)

        assert complete(conn, job_id, owner, topic_id) is True
        assert extend_lease(conn, job_id, owner, now, LEASE_SECONDS) is None


def test_complete_by_other_user_returns_false(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        other = _user(conn, "bob")
        topic_id = _topic(conn)
        job_id = enqueue(conn, owner, "tag this")
        assert claim_next(conn, owner, T0, LEASE_SECONDS) is not None

        assert complete(conn, job_id, other, topic_id) is False
        assert fail(conn, job_id, other) is False
        still = get_job(conn, job_id, owner)
        assert still is not None
        assert still.status == "leased"

        assert complete(conn, job_id, owner, topic_id) is True
        done = get_job(conn, job_id, owner)
        assert done is not None
        assert done.status == "done"
        assert done.result_topic_id == topic_id


def test_get_job_cross_user_is_none(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        other = _user(conn, "bob")
        job_id = enqueue(conn, owner, "tag this")

        assert get_job(conn, job_id, other) is None
        found = get_job(conn, job_id, owner)
        assert found is not None
        assert found.payload == "tag this"


def test_cancel_queued_job_fails_it_with_cancelled_code(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        job_id = enqueue(conn, owner, "tag this")

        assert cancel(conn, job_id, owner) is True
        job = get_job(conn, job_id, owner)
        assert job is not None
        assert job.status == "failed"
        assert job.lease_expires_at is None
        assert job.output == {"error": "cancelled"}


def test_cancel_leased_job_clears_its_lease(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        job_id = enqueue(conn, owner, "tag this")
        assert claim_next(conn, owner, T0, LEASE_SECONDS) is not None

        assert cancel(conn, job_id, owner) is True
        job = get_job(conn, job_id, owner)
        assert job is not None
        assert job.status == "failed"
        assert job.lease_expires_at is None


def test_cancel_another_users_job_changes_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        other = _user(conn, "bob")
        job_id = enqueue(conn, owner, "tag this")

        assert cancel(conn, job_id, other) is False
        job = get_job(conn, job_id, owner)
        assert job is not None
        assert job.status == "queued"
        assert job.output is None


def test_cancel_done_job_changes_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        topic_id = _topic(conn)
        job_id = enqueue(conn, owner, "tag this")
        assert claim_next(conn, owner, T0, LEASE_SECONDS) is not None
        assert complete(conn, job_id, owner, topic_id) is True

        assert cancel(conn, job_id, owner) is False
        job = get_job(conn, job_id, owner)
        assert job is not None
        assert job.status == "done"
        assert job.result_topic_id == topic_id


def test_cancelled_job_is_never_claimed(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        owner = _user(conn, "alice")
        job_id = enqueue(conn, owner, "tag this")
        assert cancel(conn, job_id, owner) is True

        assert claim_next(conn, owner, T0, LEASE_SECONDS) is None
        assert (
            claim_next(conn, owner, T0 + timedelta(seconds=LEASE_SECONDS + 1), LEASE_SECONDS)
            is None
        )


def test_empty_queue_claims_none(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        assert claim_next(conn, user, T0, LEASE_SECONDS) is None


def test_enqueue_defaults_to_tag_kind(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = enqueue(conn, user, "tag this")

        job = get_job(conn, job_id, user)
        assert job is not None
        assert job.kind == "tag"
        assert job.output is None


def test_row_inserted_without_kind_reads_as_tag(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        row = conn.execute(
            "INSERT INTO jobs (user_id, payload, status) VALUES (%s, 'p', 'queued') RETURNING id",
            (user,),
        ).fetchone()
        assert row is not None
        job = get_job(conn, row[0], user)
        assert job is not None
        assert job.kind == "tag"


def test_kind_filter_skips_other_kinds(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        embed_id = enqueue(conn, user, "embed this", kind="embed")
        tag_id = enqueue(conn, user, "tag this")

        # Default claim takes the tag job even though the embed job is older.
        tag = claim_next(conn, user, T0, LEASE_SECONDS)
        assert tag is not None
        assert tag.id == tag_id
        assert tag.kind == "tag"

        embed = claim_next(conn, user, T0, LEASE_SECONDS, kinds=("embed",))
        assert embed is not None
        assert embed.id == embed_id
        assert embed.kind == "embed"


def test_default_claims_tag_only(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        enqueue(conn, user, "embed this", kind="embed")

        assert claim_next(conn, user, T0, LEASE_SECONDS) is None
        assert claim_next(conn, user, T0, LEASE_SECONDS, kinds=("embed",)) is not None


def test_stale_lease_cannot_complete_fail_or_store_output(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        topic_id = _topic(conn)
        job_id = enqueue(conn, user, "tag this")
        first = claim_next(conn, user, T0, LEASE_SECONDS)
        assert first is not None
        later = T0 + timedelta(seconds=LEASE_SECONDS + 1)
        second = claim_next(conn, user, later, LEASE_SECONDS)
        assert second is not None
        stale, current = first.lease_expires_at, second.lease_expires_at
        assert stale != current

        assert fail(conn, job_id, user, stale) is False
        assert complete(conn, job_id, user, topic_id, stale) is False
        assert store_output(conn, job_id, user, {"a": 1}, stale) is None
        held = get_job(conn, job_id, user)
        assert held is not None
        assert held.status == "leased"

        assert store_output(conn, job_id, user, {"a": 1}, current) is not None
        assert complete(conn, job_id, user, topic_id, current) is True


def test_background_kind_is_claimed_after_every_other_kind(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        match_ids = [enqueue(conn, user, f"pair {n}", kind="scan.match") for n in range(3)]
        classify_id = enqueue(conn, user, "classify this", kind="classify")

        claimed = [
            claim_next(conn, user, T0, LEASE_SECONDS, kinds=("classify", "scan.match"))
            for _ in range(4)
        ]
        assert [job.id for job in claimed if job is not None] == [classify_id, *match_ids]


def test_background_kinds_alone_are_claimed_in_id_order(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        match_ids = [enqueue(conn, user, f"pair {n}", kind="scan.match") for n in range(3)]

        claimed = [
            claim_next(conn, user, T0, LEASE_SECONDS, kinds=("scan.match",)) for _ in range(3)
        ]
        assert [job.id for job in claimed if job is not None] == match_ids
