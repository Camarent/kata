"""Calibration probe (task-17): search steps, caps, cycle safety, known-store protection, isolation."""

from __future__ import annotations

import math
from datetime import UTC, datetime, timedelta
from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.config import Config
from kata_core.study.calibration import (
    CalibrationRefused,
    ProbeState,
    chain_for,
    finish_probe,
    known_concepts,
    load_requires,
    next_probe,
    record_answer,
    start_probe,
)
from kata_core.storage.users import create_user
from kata_core.study.known import get_known
from support.concepts import mark_merged, seed_concept
from support.learning import seed_known
from support.oidc import FakeOidcValidator, bearer_and_user, bearer_for
from support.scratch_db import ScratchDatabase

START = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
USER_A = 1
MAX_MINUTES = 10


@pytest.fixture
def user_a(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        return create_user(conn, "alice")


@pytest.fixture
def user_b(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        return create_user(conn, "bob")


def _linear_prerequisites(length: int) -> dict[int, list[int]]:
    """Concept i requires concept i-1, so the chain of concept length-1 has `length` concepts."""
    return {index: [index - 1] for index in range(1, length)}


def _state(chain: tuple[int, ...], max_questions: int = 100, user_id: int = USER_A) -> ProbeState:
    return start_probe(
        user_id=user_id,
        chain=chain,
        max_questions=max_questions,
        max_minutes=MAX_MINUTES,
        started_at=START,
    )


def _run_against(state: ProbeState, known_count: int) -> tuple[ProbeState, int]:
    """Answer each probe as the learner would: correct when the probe sits in the known prefix."""
    steps = 0
    while (probe := next_probe(state, START)) is not None:
        correct = state.chain.index(probe) < known_count
        state = record_answer(state, correct, START)
        steps += 1
    return state, steps


@pytest.mark.parametrize("known_count", [0, 1, 7, 15, 16], ids=lambda n: f"known-{n}")
def test_search_finds_highest_known_in_log_steps(known_count: int) -> None:
    chain = chain_for(15, _linear_prerequisites(16))
    state, steps = _run_against(_state(chain), known_count)
    assert len(chain) == 16
    assert len(known_concepts(state)) == known_count
    assert steps <= math.ceil(math.log2(len(chain) + 1))


def test_chain_puts_foundation_first_and_target_last() -> None:
    chain = chain_for(3, {3: [2, 1], 2: [1]})
    assert chain == (1, 2, 3)


def test_cycle_in_requires_terminates_with_each_concept_once() -> None:
    chain = chain_for(1, {1: [2], 2: [1]})
    assert sorted(chain) == [1, 2]
    assert len(chain) == len(set(chain))


def test_question_cap_stops_run_and_refuses_next_answer() -> None:
    state = _state(chain_for(7, _linear_prerequisites(8)), max_questions=2)
    state = record_answer(state, True, START)
    state = record_answer(state, False, START)
    assert next_probe(state, START) is None
    with pytest.raises(CalibrationRefused, match="over after 2 of 2"):
        record_answer(state, True, START)


def test_minute_cap_stops_run() -> None:
    state = _state(chain_for(7, _linear_prerequisites(8)))
    after_cap = START + timedelta(minutes=MAX_MINUTES)
    assert next_probe(state, after_cap) is None
    with pytest.raises(CalibrationRefused):
        record_answer(state, True, after_cap)


def _seed_concepts(conn: psycopg.Connection[Any], user_id: int, count: int) -> list[int]:
    return [seed_concept(conn, f"Concept {index}", user_id) for index in range(count)]


def _seed_requires(conn: psycopg.Connection[Any], ids: list[int]) -> None:
    for index in range(1, len(ids)):
        conn.execute(
            "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) VALUES (%s, %s, 'requires')",
            (ids[index], ids[index - 1]),
        )


def test_load_requires_follows_transitive_chain(db: ScratchDatabase, user_a: int) -> None:
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 4)
        _seed_requires(conn, ids)
        requires = load_requires(conn, user_a, ids[3])
    assert chain_for(ids[3], requires) == tuple(ids)


def test_finish_writes_known_below_highest_correct_and_keeps_confirmed_and_built(
    db: ScratchDatabase,
    user_a: int,
) -> None:
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 5)
        seed_known(conn, user_a, ids[1], "known", "confirmed", None)
        seed_known(conn, user_a, ids[2], "known", "built", None)
        seed_known(conn, user_a, ids[3], "learning", "provisional", None)
        state = record_answer(_state(tuple(ids), user_id=user_a), True, START)
        state = record_answer(state, True, START)
        state = record_answer(state, True, START)
        changed = finish_probe(conn, state)
        confirmed = get_known(conn, user_a, ids[1])
        built = get_known(conn, user_a, ids[2])
        learning = get_known(conn, user_a, ids[3])
        fresh = get_known(conn, user_a, ids[0])
    assert confirmed is not None and confirmed.confidence == "confirmed"
    assert built is not None and built.confidence == "built"
    assert learning is not None and learning.state == "known"
    assert learning.basis == "calibration"
    assert fresh is not None and fresh.basis == "calibration"
    assert ids[0] in changed and ids[3] in changed
    assert ids[1] not in changed and ids[2] not in changed


def test_finish_records_calibration_evidence_for_every_concept_found_known(
    db: ScratchDatabase,
    user_a: int,
) -> None:
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 5)
        seed_known(conn, user_a, ids[1], "known", "confirmed", None)
        state = record_answer(_state(tuple(ids), user_id=user_a), True, START)
        state = record_answer(state, True, START)
        state = record_answer(state, True, START)
        finish_probe(conn, state)
        rows = conn.execute(
            "SELECT DISTINCT concept_id FROM study_known_history "
            "WHERE user_id = %s AND kind = 'calibration'",
            (user_a,),
        ).fetchall()
    assert {int(row[0]) for row in rows} == set(known_concepts(state))


def test_finish_leaves_other_users_rows_alone(
    db: ScratchDatabase, user_a: int, user_b: int
) -> None:
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 3)
        seed_known(conn, user_b, ids[0], "learning", "provisional", None)
        before = get_known(conn, user_b, ids[0])
        state = record_answer(_state(tuple(ids), user_id=user_a), True, START)
        finish_probe(conn, state)
        after = get_known(conn, user_b, ids[0])
    assert before is not None
    assert after is not None
    assert (after.state, after.confidence, after.basis) == (
        before.state,
        before.confidence,
        before.basis,
    )


def _app_client(db: ScratchDatabase, cfg: Config) -> Iterator[TestClient]:
    app = create_app(cfg)

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    with TestClient(app) as http:
        yield http


def _with_study(cfg: Config, **values: int) -> Config:
    """A copy of `cfg` with the given `[study]` values replaced."""
    sections = {section: dict(items) for section, items in cfg.sections.items()}
    sections["study"].update(values)
    return Config(sections=sections)


@pytest.fixture
def client(db: ScratchDatabase, cfg: Config) -> Iterator[TestClient]:
    yield from _app_client(db, cfg)


@pytest.fixture
def capped_client(db: ScratchDatabase, cfg: Config) -> Iterator[TestClient]:
    yield from _app_client(db, _with_study(cfg, calibration_max_questions=2))


def _start(client: TestClient, headers: dict[str, str], concept_id: int) -> Any:
    resp = client.post("/study/calibration", json={"concept_id": concept_id}, headers=headers)
    assert resp.status_code == 201, resp.text
    return resp.json()


def _answer(client: TestClient, headers: dict[str, str], run_id: int, correct: bool) -> Any:
    return client.post(
        f"/study/calibration/{run_id}/answer", json={"correct": correct}, headers=headers
    )


def test_route_runs_to_the_end_and_writes_the_chain(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers = bearer_and_user(db, "alice")
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 3)
        _seed_requires(conn, ids)
    started = _start(client, headers, ids[2])
    assert started["probe"] == ids[1]
    second = _answer(client, headers, started["run_id"], True).json()
    assert second["probe"] == ids[2] and second["done"] is False
    last = _answer(client, headers, started["run_id"], True)
    assert last.status_code == 200, last.text
    assert last.json()["done"] is True
    assert sorted(last.json()["written"]) == sorted(ids)
    assert _answer(client, headers, started["run_id"], True).status_code == 409


def test_route_reply_names_the_probe_and_the_written_concepts(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers = bearer_and_user(db, "alice")
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 3)
        _seed_requires(conn, ids)
    started = _start(client, headers, ids[2])
    assert started["probe_name"] == "Concept 1"
    second = _answer(client, headers, started["run_id"], True).json()
    assert second["probe_name"] == "Concept 2"
    last = _answer(client, headers, started["run_id"], True).json()
    assert last["done"] is True
    assert last["written_names"] == ["Concept 0", "Concept 1", "Concept 2"]


def test_route_leaves_out_the_name_of_a_concept_the_caller_cannot_see(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_bob, _ = bearer_and_user(db, "bob")
    user_a, headers = bearer_and_user(db, "alice")
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 3)
        _seed_requires(conn, ids)
        conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key, "
            "owner_user_id) VALUES (%s, 'bob private', 'a', 'core', 'recall', 'bob-k', %s)",
            (ids[1], user_bob),
        )
    started = _start(client, headers, ids[2])
    assert started["probe"] == ids[1]
    assert started["probe_name"] is None
    second = _answer(client, headers, started["run_id"], True).json()
    assert second["probe_name"] == "Concept 2"
    last = _answer(client, headers, started["run_id"], True).json()
    assert last["done"] is True
    assert sorted(last["written"]) == sorted(ids)
    assert last["written_names"] == ["Concept 0", "Concept 2"]


def test_route_question_cap_from_config_refuses_the_answer_past_it(
    capped_client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers = bearer_and_user(db, "alice")
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 8)
        _seed_requires(conn, ids)
    run_id = _start(capped_client, headers, ids[7])["run_id"]
    assert _answer(capped_client, headers, run_id, False).json()["done"] is False
    closing = _answer(capped_client, headers, run_id, False).json()
    assert closing["done"] is True and closing["written"] == []
    refused = _answer(capped_client, headers, run_id, True)
    assert refused.status_code == 409


def test_route_minute_cap_answer_is_409_and_still_writes_the_result(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers = bearer_and_user(db, "alice")
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 3)
        _seed_requires(conn, ids)
    run_id = _start(client, headers, ids[2])["run_id"]
    assert _answer(client, headers, run_id, True).status_code == 200
    long_ago = (datetime.now(UTC) - timedelta(days=1)).isoformat()
    with db.connect() as conn:
        conn.execute(
            "UPDATE study_conversations SET state = (state::jsonb || "
            "jsonb_build_object('started_at', %s::text))::text WHERE id = %s",
            (long_ago, run_id),
        )
    refused = _answer(client, headers, run_id, True)
    assert refused.status_code == 409
    assert refused.json()["done"] is True
    assert "minute cap" in refused.json()["detail"]
    assert refused.json()["probe_name"] is None
    assert sorted(refused.json()["written_names"]) == ["Concept 0", "Concept 1"]
    with db.connect() as conn:
        ended = conn.execute(
            "SELECT ended_at IS NOT NULL FROM study_conversations WHERE id = %s", (run_id,)
        ).fetchone()
        assert ended is not None and ended[0] is True
    assert sorted(refused.json()["written"]) == sorted(ids[:2])


def test_route_start_with_zero_question_cap_is_done_at_once(
    db: ScratchDatabase, cfg: Config
) -> None:
    user_a, headers = bearer_and_user(db, "alice")
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 2)
        _seed_requires(conn, ids)
    for http in _app_client(db, _with_study(cfg, calibration_max_questions=0)):
        started = _start(http, headers, ids[1])
        assert started["probe"] is None and started["done"] is True


def test_route_run_belongs_to_its_owner(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers = bearer_and_user(db, "alice")
    with db.connect() as conn:
        ids = _seed_concepts(conn, user_a, 2)
        _seed_requires(conn, ids)
    run_id = _start(client, headers, ids[1])["run_id"]
    other = _answer(client, bearer_for(db, "bob"), run_id, True)
    assert other.status_code == 404


def test_route_start_on_unknown_concept_is_404(client: TestClient, db: ScratchDatabase) -> None:
    resp = client.post(
        "/study/calibration", json={"concept_id": 999_999}, headers=bearer_for(db, "alice")
    )
    assert resp.status_code == 404


def test_route_start_on_merged_concept_uses_the_canonical_chain(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_a, headers = bearer_and_user(db, "alice")
    with db.connect() as conn:
        base, target, merged = _seed_concepts(conn, user_a, 3)
        _seed_requires(conn, [base, target])
        mark_merged(conn, user_a, merged, target)
    started = _start(client, headers, merged)
    assert started["probe"] == base
