"""Relay calls on the jobs queue against a real Postgres: ownership, leases, caps, answers."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any, get_args

import psycopg
import pytest
from kata_core.config import Config
from kata_core.jobs.failure import ProviderReason
from kata_core.jobs.queue import Job
from kata_core.relay import service as relay_service
from kata_core.relay.contract import NeutralResult, NeutralUsage
from kata_core.relay.service import (
    RELAY_CLOUD_KIND,
    FailureReason,
    RelayRefused,
    enqueue_call,
    poll,
    post_failure,
    post_neutral_result,
    take_next,
)
from pydantic import ValidationError
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
LEASE_SECONDS = 60
MAX_ATTEMPTS = 3
MAX_REQUEST_BYTES = 10
MAX_ANSWER_BYTES = 200
PRESENCE_WINDOW_SECONDS = 20
CFG = Config(
    sections={
        "relay": {
            "lease_seconds": LEASE_SECONDS,
            "max_attempts": MAX_ATTEMPTS,
            "max_request_bytes": MAX_REQUEST_BYTES,
            "max_answer_bytes": MAX_ANSWER_BYTES,
            "timeout_seconds": 60,
            "presence_window_seconds": PRESENCE_WINDOW_SECONDS,
        }
    }
)


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def _lease(job: Job | None) -> datetime:
    assert job is not None
    assert job.lease_expires_at is not None
    return job.lease_expires_at


def test_other_user_never_takes_or_answers_a_call(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        bob = _user(conn, "bob")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG)

        assert take_next(conn, bob, T0, cfg=CFG) is None
        leased = take_next(conn, alice, T0, cfg=CFG)
        assert leased is not None
        assert leased.id == job_id
        assert poll(conn, job_id, bob) is None
        assert (
            post_neutral_result(conn, job_id, bob, _result("mine"), _lease(leased), cfg=CFG)
            is False
        )
        assert post_failure(conn, job_id, bob, FailureReason.TIMEOUT, _lease(leased)) is False


def test_expired_lease_is_taken_again_and_old_lease_cannot_answer(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG)
        first = take_next(conn, alice, T0, cfg=CFG)
        assert first is not None
        later = T0 + timedelta(seconds=LEASE_SECONDS + 1)

        second = take_next(conn, alice, later, cfg=CFG)

        assert second is not None
        assert second.id == job_id
        assert _lease(second) != _lease(first)
        assert (
            post_neutral_result(conn, job_id, alice, _result("stale"), _lease(first), cfg=CFG)
            is False
        )
        assert (
            post_neutral_result(conn, job_id, alice, _result("fresh"), _lease(second), cfg=CFG)
            is True
        )


def test_call_that_used_max_attempts_leases_is_failed_not_leased_again(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG)
        lease_gap = timedelta(seconds=LEASE_SECONDS + 1)
        for attempt in range(MAX_ATTEMPTS):
            assert take_next(conn, alice, T0 + attempt * lease_gap, cfg=CFG) is not None

        assert take_next(conn, alice, T0 + MAX_ATTEMPTS * lease_gap, cfg=CFG) is None
        job = poll(conn, job_id, alice)
        assert job is not None
        assert job.status == "failed"


def test_answer_is_not_kept_when_the_call_is_not_completed(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(relay_service, "complete", lambda *args, **kwargs: False)
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG)
        leased = take_next(conn, alice, T0, cfg=CFG)

        assert (
            post_neutral_result(conn, job_id, alice, _result("one"), _lease(leased), cfg=CFG)
            is False
        )

        job = poll(conn, job_id, alice)
        assert job is not None
        assert job.status == "leased"
        assert job.output is None


def test_second_answer_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG)
        leased = take_next(conn, alice, T0, cfg=CFG)
        assert leased is not None
        assert (
            post_neutral_result(conn, job_id, alice, _result("one"), _lease(leased), cfg=CFG)
            is True
        )

        assert (
            post_neutral_result(conn, job_id, alice, _result("two"), _lease(leased), cfg=CFG)
            is False
        )
        assert post_failure(conn, job_id, alice, FailureReason.MODEL_ERROR, _lease(leased)) is False
        job = poll(conn, job_id, alice)
        assert job is not None
        assert job.status == "done"
        assert job.output == _result("one").model_dump(mode="json")


def test_failure_stores_only_the_reason_code(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG)
        leased = take_next(conn, alice, T0, cfg=CFG)
        assert leased is not None

        assert post_failure(conn, job_id, alice, FailureReason.TIMEOUT, _lease(leased)) is True

        job = poll(conn, job_id, alice)
        assert job is not None
        assert job.status == "failed"
        assert job.output == {"reason": "timeout"}


def test_failure_reason_set_covers_every_provider_reason() -> None:
    provider_values = set(get_args(ProviderReason))
    reason_values = {member.value for member in FailureReason}
    assert provider_values <= reason_values, f"missing {sorted(provider_values - reason_values)}"


@pytest.mark.parametrize(
    "reason",
    [
        "no_credit",
        "key_rejected",
        "model_not_found",
        "too_large",
        "offline",
        "permission_missing",
        "auth",
    ],
)
def test_new_and_old_failure_reasons_are_stored_and_read_back(
    db: ScratchDatabase, reason: str
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG)
        leased = take_next(conn, alice, T0, cfg=CFG)
        assert leased is not None

        assert post_failure(conn, job_id, alice, FailureReason(reason), _lease(leased)) is True

        job = poll(conn, job_id, alice)
        assert job is not None
        assert job.status == "failed"
        assert job.output == {"reason": reason}


def test_request_at_cap_is_queued_and_one_byte_over_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")

        enqueue_call(conn, alice, "x" * MAX_REQUEST_BYTES, cfg=CFG)
        with pytest.raises(RelayRefused):
            enqueue_call(conn, alice, "x" * (MAX_REQUEST_BYTES + 1), cfg=CFG)


def test_answer_at_cap_is_stored_and_one_byte_over_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG)
        leased = take_next(conn, alice, T0, cfg=CFG)
        assert leased is not None

        text_room = MAX_ANSWER_BYTES - _neutral_bytes("")
        with pytest.raises(RelayRefused):
            post_neutral_result(
                conn, job_id, alice, _result("y" * (text_room + 1)), _lease(leased), cfg=CFG
            )
        job = poll(conn, job_id, alice)
        assert job is not None
        assert job.status == "leased"

        assert (
            post_neutral_result(
                conn, job_id, alice, _result("y" * text_room), _lease(leased), cfg=CFG
            )
            is True
        )


def test_user_who_never_polled_is_not_present(no_polls: None) -> None:
    assert relay_service.polled_recently(7, T0, cfg=CFG) is False


def test_poll_just_now_is_present(no_polls: None) -> None:
    relay_service.record_poll(7, T0)

    assert relay_service.polled_recently(7, T0, cfg=CFG) is True


def test_poll_exactly_at_window_edge_is_present(no_polls: None) -> None:
    relay_service.record_poll(7, T0)
    edge = T0 + timedelta(seconds=PRESENCE_WINDOW_SECONDS)

    assert relay_service.polled_recently(7, edge, cfg=CFG) is True


def test_poll_older_than_window_is_not_present(no_polls: None) -> None:
    relay_service.record_poll(7, T0)
    late = T0 + timedelta(seconds=PRESENCE_WINDOW_SECONDS + 1)

    assert relay_service.polled_recently(7, late, cfg=CFG) is False


def test_presence_of_one_user_never_comes_from_another(no_polls: None) -> None:
    relay_service.record_poll(7, T0)

    assert relay_service.polled_recently(8, T0, cfg=CFG) is False


def test_chat_poll_never_makes_the_cloud_present(no_polls: None) -> None:
    relay_service.record_poll(7, T0)

    assert relay_service.polled_recently(7, T0, cfg=CFG, kind=RELAY_CLOUD_KIND) is False


def test_cloud_poll_makes_the_cloud_present_and_not_the_chat(no_polls: None) -> None:
    relay_service.record_poll(7, T0, RELAY_CLOUD_KIND)

    assert relay_service.polled_recently(7, T0, cfg=CFG, kind=RELAY_CLOUD_KIND) is True
    assert relay_service.polled_recently(7, T0, cfg=CFG) is False


def test_next_without_kind_skips_a_waiting_cloud_call(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        enqueue_call(conn, alice, "cloud", cfg=CFG, kind=RELAY_CLOUD_KIND)

        assert take_next(conn, alice, T0, cfg=CFG) is None


def test_next_with_cloud_kind_leases_the_cloud_call(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "cloud", cfg=CFG, kind=RELAY_CLOUD_KIND)

        leased = take_next(conn, alice, T0, cfg=CFG, kinds=(RELAY_CLOUD_KIND,))

        assert leased is not None
        assert leased.id == job_id
        assert leased.kind == RELAY_CLOUD_KIND


def test_cloud_request_over_cap_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")

        with pytest.raises(RelayRefused):
            enqueue_call(conn, alice, "x" * (MAX_REQUEST_BYTES + 1), cfg=CFG, kind=RELAY_CLOUD_KIND)


def test_unknown_kind_is_refused_before_queueing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        unknown: Any = "jobs.other"

        with pytest.raises(ValueError, match="relay kind"):
            enqueue_call(conn, alice, "hi", cfg=CFG, kind=unknown)


def test_no_key_and_auth_failures_store_their_reason_code(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        for reason, expected in ((FailureReason.NO_KEY, "no_key"), (FailureReason.AUTH, "auth")):
            job_id = enqueue_call(conn, alice, "hi", cfg=CFG, kind=RELAY_CLOUD_KIND)
            leased = take_next(conn, alice, T0, cfg=CFG, kinds=(RELAY_CLOUD_KIND,))
            assert leased is not None

            assert post_failure(conn, job_id, alice, reason, _lease(leased)) is True

            job = poll(conn, job_id, alice)
            assert job is not None
            assert job.output == {"reason": expected}


# A neutral result is larger than the 12-byte answer cap of CFG, so usage tests use a roomier cap.
USAGE_CFG = Config(
    sections={
        "relay": {
            "lease_seconds": LEASE_SECONDS,
            "max_attempts": MAX_ATTEMPTS,
            "max_request_bytes": MAX_REQUEST_BYTES,
            "max_answer_bytes": 4096,
            "timeout_seconds": 60,
            "presence_window_seconds": PRESENCE_WINDOW_SECONDS,
        }
    }
)


def _result(text: str = "hi", usage_model: str = "claude-test") -> NeutralResult:
    return NeutralResult(
        v=2,
        engine="cloud",
        text=text,
        usage=NeutralUsage(input_tokens=3, output_tokens=5, model=usage_model),
    )


def _neutral_bytes(text: str) -> int:
    """Size of the neutral result JSON the answer cap is measured on, as post_neutral_result stores it."""
    body = _result(text=text).model_dump(mode="json")
    return len(json.dumps(body, ensure_ascii=False).encode("utf-8"))


def _addon_rows(conn: psycopg.Connection[Any], user_id: int) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT model, input_tokens, output_tokens, calls FROM usage_addon_daily WHERE user_id = %s",
        (user_id,),
    ).fetchall()


def test_neutral_result_with_usage_records_one_addon_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG, kind=RELAY_CLOUD_KIND)
        leased = take_next(conn, alice, T0, cfg=CFG, kinds=(RELAY_CLOUD_KIND,))

        assert post_neutral_result(conn, job_id, alice, _result(), _lease(leased), cfg=USAGE_CFG)

        assert _addon_rows(conn, alice) == [("claude-test", 3, 5, 1)]


def test_neutral_result_without_usage_records_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG, kind=RELAY_CLOUD_KIND)
        leased = take_next(conn, alice, T0, cfg=CFG, kinds=(RELAY_CLOUD_KIND,))
        result = NeutralResult(v=2, engine="cloud", text="hi", usage=None)

        assert post_neutral_result(conn, job_id, alice, result, _lease(leased), cfg=USAGE_CFG)

        assert _addon_rows(conn, alice) == []


def test_empty_usage_model_is_recorded_under_the_engine_name(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG, kind=RELAY_CLOUD_KIND)
        leased = take_next(conn, alice, T0, cfg=CFG, kinds=(RELAY_CLOUD_KIND,))

        post_neutral_result(
            conn, job_id, alice, _result(usage_model=""), _lease(leased), cfg=USAGE_CFG
        )

        assert _addon_rows(conn, alice) == [("cloud", 3, 5, 1)]


def test_refused_neutral_post_on_expired_lease_records_no_usage(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG, kind=RELAY_CLOUD_KIND)
        first = take_next(conn, alice, T0, cfg=CFG, kinds=(RELAY_CLOUD_KIND,))
        later = T0 + timedelta(seconds=LEASE_SECONDS + 1)
        assert take_next(conn, alice, later, cfg=CFG, kinds=(RELAY_CLOUD_KIND,)) is not None

        assert (
            post_neutral_result(conn, job_id, alice, _result(), _lease(first), cfg=USAGE_CFG)
            is False
        )

        assert _addon_rows(conn, alice) == []


def test_over_cap_neutral_post_on_leased_call_is_refused_and_records_no_usage(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        job_id = enqueue_call(conn, alice, "hi", cfg=CFG, kind=RELAY_CLOUD_KIND)
        leased = take_next(conn, alice, T0, cfg=CFG, kinds=(RELAY_CLOUD_KIND,))

        # The cap is one byte under the neutral result JSON: refused before any write.
        tight = Config(sections={"relay": {"max_answer_bytes": _neutral_bytes("hi") - 1}})
        with pytest.raises(RelayRefused):
            post_neutral_result(conn, job_id, alice, _result(), _lease(leased), cfg=tight)

        assert _addon_rows(conn, alice) == []


def test_negative_usage_counts_are_refused_by_the_contract() -> None:
    with pytest.raises(ValidationError):
        NeutralUsage(input_tokens=-1, output_tokens=0, model="m")
    with pytest.raises(ValidationError):
        NeutralUsage(input_tokens=0, output_tokens=-1, model="m")
