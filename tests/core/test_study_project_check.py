"""Project check event: build attempts, known built on a pass, unknown names counted, malformed skipped.

Runs against a real migrated Postgres scratch database; every test gets its own database.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.events.envelope import Envelope, validate
from kata_core.events.store import ingest
from kata_core.study.known import get_known
from kata_core.study.project_check import record_project_check
from support.concepts import count_concepts, seed_concept
from support.learning import seed_known
from support.oidc import FAKE_PREFIX, bearer_and_user
from support.scratch_db import ScratchDatabase

NOW = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
BUILD_TOPIC = ("Build",)


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _concept(conn: psycopg.Connection[Any], user_id: int, name: str) -> int:
    return seed_concept(conn, name, user_id, topic_path=BUILD_TOPIC)


def _payload(concepts: Any, **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "project": "kata",
        "check": "pytest -q",
        "concepts": concepts,
        "passed": True,
        "exit_code": 0,
        "duration_ms": 1200,
    }
    payload.update(overrides)
    return payload


def _envelope(payload: dict[str, Any], event_id: str = "evt-check-1") -> Envelope:
    result = validate(
        {
            "event_id": event_id,
            "type": "project.check",
            "occurred_at": NOW.isoformat(),
            "payload": payload,
        },
        NOW,
    )
    assert isinstance(result, Envelope)
    return result


def _count(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...]) -> int:
    row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def test_passed_check_sets_known_built_with_history_row(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    cell = _concept(conn, alice, "Cell")
    assert ingest(conn, alice, _envelope(_payload(["Cell"])), NOW) == "accepted"
    known = get_known(conn, alice, cell)
    assert known is not None
    assert (known.state, known.confidence, known.basis) == ("known", "built", "build")
    history = _count(conn, "SELECT count(*) FROM study_known_history WHERE user_id = %s", (alice,))
    assert history == 1


def test_passed_check_raises_provisional_known_to_built(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    cell = _concept(conn, alice, "Cell")
    seed_known(conn, alice, cell, "known", "provisional", "build")
    assert ingest(conn, alice, _envelope(_payload(["Cell"])), NOW) == "accepted"
    known = get_known(conn, alice, cell)
    assert known is not None
    assert (known.state, known.confidence) == ("known", "built")


def test_failed_check_writes_attempt_and_never_lowers_known(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    cell = _concept(conn, alice, "Cell")
    ingest(conn, alice, _envelope(_payload(["Cell"])), NOW)
    assert (
        ingest(conn, alice, _envelope(_payload(["Cell"], passed=False, exit_code=1), "evt-2"), NOW)
        == "accepted"
    )
    known = get_known(conn, alice, cell)
    assert known is not None
    assert (known.state, known.confidence) == ("known", "built")
    wrong = _count(
        conn,
        "SELECT count(*) FROM study_attempts WHERE user_id = %s AND concept_id = %s "
        "AND verdict = 'wrong' AND mode = 'build' AND grader = 'check' AND qtype = 'project'",
        (alice, cell),
    )
    assert wrong == 1


def test_failed_check_on_known_opens_a_lower_question_showing_the_check(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    cell = _concept(conn, alice, "Cell")
    ingest(conn, alice, _envelope(_payload(["Cell"])), NOW)
    ingest(conn, alice, _envelope(_payload(["Cell"], passed=False, exit_code=1), "evt-2"), NOW)
    shown = conn.execute(
        "SELECT a.asked, a.answer FROM study_lower_questions q "
        "JOIN study_known_history h ON h.id = q.history_id "
        "JOIN study_attempts a ON a.id = h.attempt_id "
        "WHERE q.user_id = %s AND q.concept_id = %s AND q.status = 'open'",
        (alice, cell),
    ).fetchall()
    assert shown == [("pytest -q", "exit code 1")]


def test_failed_check_on_unknown_concept_leaves_evidence_and_no_question(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    cell = _concept(conn, alice, "Cell")
    ingest(conn, alice, _envelope(_payload(["Cell"], passed=False, exit_code=1)), NOW)
    known = get_known(conn, alice, cell)
    assert known is None
    evidence = _count(
        conn,
        "SELECT count(*) FROM study_known_history WHERE user_id = %s AND kind = 'project'",
        (alice,),
    )
    questions = _count(
        conn, "SELECT count(*) FROM study_lower_questions WHERE user_id = %s", (alice,)
    )
    assert (evidence, questions) == (1, 0)


def test_unknown_concept_name_is_counted_and_creates_no_kg_row(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    _concept(conn, alice, "Cell")
    before = count_concepts(conn)
    resolution = record_project_check(conn, alice, _payload(["Cell", "Nonexistent thing"]), NOW)
    assert resolution is not None
    assert resolution.unmatched == 1
    assert len(resolution.concept_ids) == 1
    assert count_concepts(conn) == before


def test_user_b_rows_are_untouched(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    cell = _concept(conn, alice, "Cell")
    ingest(conn, alice, _envelope(_payload(["Cell"])), NOW)
    assert get_known(conn, bob, cell) is None
    assert _count(conn, "SELECT count(*) FROM study_attempts WHERE user_id = %s", (bob,)) == 0


def test_duplicate_event_id_writes_nothing_twice(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    _concept(conn, alice, "Cell")
    assert ingest(conn, alice, _envelope(_payload(["Cell"])), NOW) == "accepted"
    assert ingest(conn, alice, _envelope(_payload(["Cell"])), NOW) == "duplicate"
    assert _count(conn, "SELECT count(*) FROM study_attempts WHERE user_id = %s", (alice,)) == 1
    assert (
        _count(conn, "SELECT count(*) FROM study_known_history WHERE user_id = %s", (alice,)) == 1
    )


@pytest.mark.parametrize(
    "bad_payload",
    [
        _payload(["Cell"], passed="yes"),
        _payload(["Cell"], exit_code=True),
        _payload(["Cell"], duration_ms=-1),
        _payload("Cell"),
        _payload([1, 2]),
    ],
    ids=[
        "passed_not_bool",
        "exit_code_bool",
        "negative_duration",
        "concepts_not_list",
        "concepts_not_names",
    ],
)
def test_malformed_payload_is_skipped_and_batch_goes_on(
    conn: psycopg.Connection[Any], bad_payload: dict[str, Any]
) -> None:
    alice = _user(conn, "alice")
    _concept(conn, alice, "Cell")
    assert ingest(conn, alice, _envelope(bad_payload), NOW) == "accepted"
    assert _count(conn, "SELECT count(*) FROM study_attempts WHERE user_id = %s", (alice,)) == 0


def test_machine_batch_writes_for_user_sub_and_leaves_other_users(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    bob_id, _ = bearer_and_user(db, "bob")
    with db.connect() as conn:
        _concept(conn, ana_id, "Cell")
    prefix = cfg.get("oidc", "machine_sub_prefix")
    machine = {"Authorization": f"Bearer {FAKE_PREFIX}{prefix}worker"}
    event = {
        "event_id": "pc-machine-1",
        "type": "project.check",
        "occurred_at": datetime.now(UTC).isoformat(),
        "payload": _payload(["Cell"]),
    }
    body = {"events": [event], "user_sub": f"sub-{ana_id}"}
    resp = client.post("/v1/events", json=body, headers=machine)
    assert resp.status_code == 200
    assert resp.json()["results"][0]["status"] == "accepted"
    with db.connect() as conn:
        ana_attempts = _count(
            conn, "SELECT count(*) FROM study_attempts WHERE user_id = %s", (ana_id,)
        )
        bob_attempts = _count(
            conn, "SELECT count(*) FROM study_attempts WHERE user_id = %s", (bob_id,)
        )
    assert (ana_attempts, bob_attempts) == (1, 0)
