"""Study transcripts (task-11): size cap, tutor extraction, offers, accept and dismiss, body cleared, isolation."""

from __future__ import annotations

from typing import Any
from unittest.mock import patch

import psycopg
import pytest
from fastapi.testclient import TestClient
from fakes.study_replies import TRANSCRIPT_REPLY
from support.concepts import kg_row_counts, seed_concept
from support.learning import seed_known
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

from kata_core.config import STUDY_SECTION, Config
from kata_core.jobs.queue import get_job
from kata_core.study.asks import TRANSCRIPT, TUTOR, Ask, ask_from_job
from kata_core.study.known import get_known
from kata_core.study.lines import parse_reply
from kata_core.study.prompts import LINE_FIELDS
from kata_core.study.transcripts import (
    DEFAULT_TRANSCRIPT_MAX_CHARS,
    OFFER_WHY_MAX_CHARS,
    TRANSCRIPT_MAX_CHARS_KEY,
    TranscriptTooLong,
    accept_offer,
    apply_reply,
    dismiss_offer,
    list_offers,
    queue_transcript,
    read_offers,
)

TRANSCRIPTS = "/v1/study/transcripts"
SMALL_LIMIT = 200
TRANSCRIPT_TEXT = "We covered leases: a worker claims a job and must renew before expiry."


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def _limit(limit: int) -> Config:
    return Config(sections={STUDY_SECTION: {TRANSCRIPT_MAX_CHARS_KEY: limit}})


def _queue(conn: psycopg.Connection[Any], user: int, text: str = TRANSCRIPT_TEXT) -> Ask:
    job_id = queue_transcript(conn, user, text)
    job = get_job(conn, job_id, user)
    assert job is not None
    return ask_from_job(job)


def _reply(conn: psycopg.Connection[Any], ask: Ask, reply: str) -> None:
    lines = parse_reply(reply, LINE_FIELDS[TRANSCRIPT]).lines
    apply_reply(conn, ask, lines)


def _kg_count(conn: psycopg.Connection[Any]) -> int:
    total = sum(kg_row_counts(conn).values())
    for table in ("kg_points", "kg_edges"):
        row = conn.execute(f"SELECT count(*) FROM {table}").fetchone()
        assert row is not None
        total += int(row[0])
    return total


def _transcript_row(conn: psycopg.Connection[Any], transcript_id: int) -> tuple[Any, ...]:
    row = conn.execute(
        "SELECT status, chars, body FROM study_transcripts WHERE id = %s", (transcript_id,)
    ).fetchone()
    assert row is not None
    return tuple(row)


def test_queue_stores_the_pasted_text_and_queues_a_tutor_transcript_ask(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ask = _queue(conn, alice)
        transcript_id = ask.ref_ids["transcript"]
        status, chars, body = _transcript_row(conn, transcript_id)
    assert ask.task_class == TUTOR
    assert ask.purpose == TRANSCRIPT
    assert (status, chars, body) == ("pending", len(TRANSCRIPT_TEXT), TRANSCRIPT_TEXT)


def test_text_over_the_configured_cap_is_refused_and_stores_nothing(db: ScratchDatabase) -> None:
    with patch("kata_core.study.settings.process_config", return_value=_limit(SMALL_LIMIT)):
        with db.connect() as conn:
            alice = _user(conn, "alice")
            with pytest.raises(TranscriptTooLong):
                queue_transcript(conn, alice, "x" * (SMALL_LIMIT + 1))
            count = conn.execute("SELECT count(*) FROM study_transcripts").fetchone()
    assert count is not None and count[0] == 0


def test_default_cap_applies_when_the_config_lacks_the_key(db: ScratchDatabase) -> None:
    with patch("kata_core.study.settings.process_config", return_value=Config(sections={})):
        with db.connect() as conn:
            alice = _user(conn, "alice")
            with pytest.raises(TranscriptTooLong):
                queue_transcript(conn, alice, "x" * (DEFAULT_TRANSCRIPT_MAX_CHARS + 1))


def test_offer_lines_are_parsed_a_bad_line_dropped_and_names_matched_or_kept(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        concept = seed_concept(conn, "Lease Expiry", alice)
        ask = _queue(conn, alice)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        offers = list_offers(conn, alice, ask.ref_ids["transcript"])
    assert [offer.concept_name for offer in offers] == ["Lease Expiry", "Retry Backoff"]
    assert offers[0].concept_id == concept
    assert offers[1].concept_id is None
    assert len(offers[1].why) == OFFER_WHY_MAX_CHARS


def test_body_is_cleared_and_status_extracted_after_extraction(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ask = _queue(conn, alice)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        status, chars, body = _transcript_row(conn, ask.ref_ids["transcript"])
    assert (status, body) == ("extracted", "")
    assert chars == len(TRANSCRIPT_TEXT)


def test_a_repeated_reply_adds_no_offers(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ask = _queue(conn, alice)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        offers = list_offers(conn, alice, ask.ref_ids["transcript"])
    assert len(offers) == 2


def test_the_whole_flow_writes_no_kg_rows(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        seed_concept(conn, "Lease Expiry", alice)
        before = _kg_count(conn)
        ask = _queue(conn, alice)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        offers = list_offers(conn, alice, ask.ref_ids["transcript"])
        accept_offer(conn, alice, offers[0].offer_id)
        accept_offer(conn, alice, offers[1].offer_id)
        after = _kg_count(conn)
    assert after == before


def test_accept_sets_a_matched_concept_to_learning_and_dismiss_leaves_known_alone(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        concept = seed_concept(conn, "Lease Expiry", alice)
        ask = _queue(conn, alice)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        matched, unmatched = list_offers(conn, alice, ask.ref_ids["transcript"])
        accepted = accept_offer(conn, alice, matched.offer_id)
        dismissed = dismiss_offer(conn, alice, unmatched.offer_id)
        known = get_known(conn, alice, concept)
        again = accept_offer(conn, alice, matched.offer_id)
    assert accepted is not None and accepted.status == "accepted"
    assert dismissed is not None and dismissed.status == "dismissed"
    assert known is not None and known.state == "learning"
    assert again is None


def test_another_user_cannot_read_or_act_on_the_offers(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        bob = _user(conn, "bob")
        ask = _queue(conn, alice)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        offer = list_offers(conn, alice, ask.ref_ids["transcript"])[0]
        assert read_offers(conn, ask.job_id, bob) is None
        assert accept_offer(conn, bob, offer.offer_id) is None
        assert dismiss_offer(conn, bob, offer.offer_id) is None
        still = list_offers(conn, alice, ask.ref_ids["transcript"])[0]
    assert still.status == "open"


def test_route_queues_a_transcript_and_returns_offers_once_answered(
    db: ScratchDatabase, client: TestClient
) -> None:
    _, headers = bearer_and_user(db, "alice")
    response = client.post(TRANSCRIPTS, json={"text": TRANSCRIPT_TEXT}, headers=headers)
    assert response.status_code == 202
    job_id = response.json()["job_id"]
    with db.connect() as conn:
        _reply(conn, _queue_for(conn, job_id), TRANSCRIPT_REPLY)
    polled = client.get(f"{TRANSCRIPTS}/{job_id}", headers=headers)
    assert polled.status_code == 200
    assert [offer["concept_name"] for offer in polled.json()["offers"]] == [
        "Lease Expiry",
        "Retry Backoff",
    ]


def test_route_refuses_text_over_the_cap_with_413(db: ScratchDatabase, client: TestClient) -> None:
    _, headers = bearer_and_user(db, "alice")
    with patch("kata_core.study.settings.process_config", return_value=_limit(SMALL_LIMIT)):
        response = client.post(TRANSCRIPTS, json={"text": "x" * (SMALL_LIMIT + 1)}, headers=headers)
    assert response.status_code == 413


def test_route_refuses_blank_text_with_422(db: ScratchDatabase, client: TestClient) -> None:
    _, headers = bearer_and_user(db, "alice")
    response = client.post(TRANSCRIPTS, json={"text": "   "}, headers=headers)
    assert response.status_code == 422


def test_route_maps_a_bad_configured_cap_to_422(db: ScratchDatabase, client: TestClient) -> None:
    _, headers = bearer_and_user(db, "alice")
    bad = Config(sections={STUDY_SECTION: {TRANSCRIPT_MAX_CHARS_KEY: "many"}})
    with patch("kata_core.study.settings.process_config", return_value=bad):
        response = client.post(TRANSCRIPTS, json={"text": TRANSCRIPT_TEXT}, headers=headers)
    assert response.status_code == 422
    assert "transcript_max_chars" in response.json()["detail"]


def test_accept_records_transcript_evidence_for_the_matched_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        concept = seed_concept(conn, "Lease Expiry", alice)
        ask = _queue(conn, alice)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        matched = list_offers(conn, alice, ask.ref_ids["transcript"])[0]
        accept_offer(conn, alice, matched.offer_id)
        rows = conn.execute(
            "SELECT concept_id FROM study_known_history WHERE user_id = %s AND kind = 'transcript'",
            (alice,),
        ).fetchall()
    assert [int(row[0]) for row in rows] == [concept]


def test_dismiss_records_no_evidence(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        seed_concept(conn, "Lease Expiry", alice)
        ask = _queue(conn, alice)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        matched = list_offers(conn, alice, ask.ref_ids["transcript"])[0]
        dismiss_offer(conn, alice, matched.offer_id)
        rows = conn.execute(
            "SELECT count(*) FROM study_known_history WHERE user_id = %s", (alice,)
        ).fetchone()
    assert rows is not None and int(rows[0]) == 0


def test_accept_never_lowers_a_higher_stored_state(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        concept = seed_concept(conn, "Lease Expiry", alice)
        seed_known(conn, alice, concept, "known", "confirmed", None)
        ask = _queue(conn, alice)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        matched = list_offers(conn, alice, ask.ref_ids["transcript"])[0]
        accepted = accept_offer(conn, alice, matched.offer_id)
        known = get_known(conn, alice, concept)
    assert accepted is not None and accepted.status == "accepted"
    assert known is not None and known.state == "known"
    assert known.confidence == "confirmed"


def test_route_hides_another_users_offers_and_actions(
    db: ScratchDatabase, client: TestClient
) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    response = client.post(TRANSCRIPTS, json={"text": TRANSCRIPT_TEXT}, headers=headers_a)
    job_id = response.json()["job_id"]
    assert client.get(f"{TRANSCRIPTS}/{job_id}", headers=headers_b).status_code == 404
    with db.connect() as conn:
        ask = _queue_for(conn, job_id)
        _reply(conn, ask, TRANSCRIPT_REPLY)
        offer_id = list_offers(conn, ask.user_id, ask.ref_ids["transcript"])[0].offer_id
    assert (
        client.post(f"{TRANSCRIPTS}/offers/{offer_id}/accept", headers=headers_b).status_code == 404
    )
    assert (
        client.post(f"{TRANSCRIPTS}/offers/{offer_id}/dismiss", headers=headers_b).status_code
        == 404
    )
    assert (
        client.post(f"{TRANSCRIPTS}/offers/{offer_id}/dismiss", headers=headers_a).status_code
        == 200
    )


def _queue_for(conn: psycopg.Connection[Any], job_id: int) -> Ask:
    row = conn.execute("SELECT user_id FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row is not None
    job = get_job(conn, job_id, int(row[0]))
    assert job is not None
    return ask_from_job(job)
