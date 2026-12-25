"""Study assistant routes (task-12): one conversation per mode, selection cap, buttons, isolation."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.jobs.queue import get_job
from kata_core.study.asks import STUDY_ASK_KIND, ask_from_job
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

CONVERSATIONS = "/v1/study/assistant/conversations"


def _concept(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_concepts (name, norm_name) VALUES (%s, %s) RETURNING id",
            (name, name.lower()),
        ).fetchone()
        assert row is not None
        return int(row[0])


def _point(db: ScratchDatabase, concept_id: int) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, "
            "identity_key, owner_user_id) VALUES (%s, 'q', 'a', 'core', 'recall', 'k', NULL)",
            (concept_id,),
        )


def _count(db: ScratchDatabase, sql: str, params: tuple[Any, ...]) -> int:
    with db.connect() as conn:
        row = conn.execute(sql, params).fetchone()
        assert row is not None
        return int(row[0])


def _start(client: TestClient, headers: dict[str, str], mode: str) -> dict[str, Any]:
    response = client.post(
        CONVERSATIONS,
        json={"mode": mode, "page_url": "https://example.test/a", "page_title": "A"},
        headers=headers,
    )
    assert response.status_code == 201
    body: dict[str, Any] = response.json()
    return body


def _turn(
    client: TestClient, headers: dict[str, str], conversation_id: int, body: dict[str, Any]
) -> Any:
    return client.post(f"{CONVERSATIONS}/{conversation_id}/turns", json=body, headers=headers)


def _ask_prompt(db: ScratchDatabase, user_name: str, job_id: int) -> str:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (user_name,)).fetchone()
        assert row is not None
        job = get_job(conn, job_id, int(row[0]))
    assert job is not None
    return ask_from_job(job).prompt


def test_free_text_prompt_quotes_the_configured_last_turns_oldest_first(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    _, headers = bearer_and_user(db, "alice")
    limit = int(cfg.get("study", "assistant_history_turns"))
    conversation = _start(client, headers, "assistant")
    for number in range(limit + 2):
        _turn(client, headers, conversation["id"], {"text": f"turn-{number}"})
    posted = _turn(client, headers, conversation["id"], {"text": "asked now"})
    prompt = _ask_prompt(db, "alice", posted.json()["turns"][-1]["ask_id"])
    quoted = [f"Earlier user turn: turn-{number}\n" for number in range(2, limit + 2)]
    positions = [prompt.index(line) for line in quoted]
    assert positions == sorted(positions)
    assert "Earlier user turn: turn-1\n" not in prompt
    assert "Earlier user turn: asked now" not in prompt
    assert "Learner question: asked now\n" in prompt


def test_free_text_turn_queues_exactly_one_ask(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation = _start(client, headers, "assistant")
    posted = _turn(client, headers, conversation["id"], {"text": "one ask only"})
    ask_ids = [turn["ask_id"] for turn in posted.json()["turns"] if turn["ask_id"] is not None]
    assert len(ask_ids) == 1


def test_button_turn_queues_no_tutor_ask(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation = _start(client, headers, "assistant")
    response = _turn(client, headers, conversation["id"], {"button": "quiz"})
    assert response.status_code == 200
    assert all(turn["ask_id"] is None for turn in response.json()["turns"])
    assert _count(db, "SELECT count(*) FROM jobs WHERE kind = %s", (STUDY_ASK_KIND,)) == 0


def test_other_users_turns_never_enter_the_prompt(client: TestClient, db: ScratchDatabase) -> None:
    _, alice_headers = bearer_and_user(db, "alice")
    _, bob_headers = bearer_and_user(db, "bob")
    alice_conversation = _start(client, alice_headers, "assistant")
    _turn(client, alice_headers, alice_conversation["id"], {"text": "alice private note"})
    bob_conversation = _start(client, bob_headers, "assistant")
    _turn(client, bob_headers, bob_conversation["id"], {"text": "bob earlier"})
    posted = _turn(client, bob_headers, bob_conversation["id"], {"text": "bob asks"})
    prompt = _ask_prompt(db, "bob", posted.json()["turns"][-1]["ask_id"])
    assert "Earlier user turn: bob earlier\n" in prompt
    assert "alice private note" not in prompt


def test_each_mode_starts_its_own_conversation(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    ids = {_start(client, headers, mode)["id"] for mode in ("assistant", "quiz", "daily")}
    assert len(ids) == 3
    fetched = client.get(
        f"{CONVERSATIONS}/{_start(client, headers, 'quiz')['id']}", headers=headers
    )
    assert fetched.status_code == 200
    assert fetched.json()["mode"] == "quiz"
    assert fetched.json()["page_title"] == "A"


def test_selection_longer_than_cap_is_cut(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    _, headers = bearer_and_user(db, "alice")
    cap = int(cfg.get("study", "selection_max_chars"))
    conversation = _start(client, headers, "assistant")
    response = _turn(
        client, headers, conversation["id"], {"text": "explain", "selection": "x" * (cap + 50)}
    )
    assert response.status_code == 200
    user_turn = response.json()["turns"][0]
    assert len(user_turn["selection"]) == cap


def test_quiz_button_creates_quiz_ref(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation = _start(client, headers, "assistant")
    response = _turn(client, headers, conversation["id"], {"button": "quiz"})
    assert response.status_code == 200
    kata_turn = response.json()["turns"][-1]
    assert kata_turn["role"] == "kata"
    assert kata_turn["ref_kind"] == "quiz"
    assert kata_turn["ref_id"] is not None


def test_daily_button_records_daily_ref_without_id(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation = _start(client, headers, "assistant")
    response = _turn(client, headers, conversation["id"], {"button": "daily"})
    assert response.status_code == 200
    kata_turn = response.json()["turns"][-1]
    assert kata_turn["ref_kind"] == "daily"
    assert kata_turn["ref_id"] is None


def test_report_button_creates_report_on_concept(client: TestClient, db: ScratchDatabase) -> None:
    user_id, headers = bearer_and_user(db, "alice")
    concept = _concept(db, "Cell")
    _point(db, concept)
    conversation = _start(client, headers, "assistant")
    response = _turn(
        client,
        headers,
        conversation["id"],
        {"button": "report", "concept_id": concept, "text": "wrong"},
    )
    assert response.status_code == 200
    kata_turn = response.json()["turns"][-1]
    assert kata_turn["ref_kind"] == "report"
    assert kata_turn["ref_id"] is not None
    reports = _count(
        db,
        "SELECT count(*) FROM study_reports WHERE user_id = %s AND entity = 'concept' "
        "AND entity_id = %s",
        (user_id, concept),
    )
    assert reports == 1


def test_explain_back_button_creates_job_ref(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    concept = _concept(db, "Cell")
    _point(db, concept)
    conversation = _start(client, headers, "assistant")
    response = _turn(
        client,
        headers,
        conversation["id"],
        {"button": "explain_back", "concept_id": concept, "text": "cells divide"},
    )
    assert response.status_code == 200
    kata_turn = response.json()["turns"][-1]
    assert kata_turn["ref_kind"] == "explain_back"
    assert kata_turn["ref_id"] is not None


def test_calibrate_button_starts_run_ref(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    concept = _concept(db, "Cell")
    conversation = _start(client, headers, "assistant")
    response = _turn(
        client, headers, conversation["id"], {"button": "calibrate", "concept_id": concept}
    )
    assert response.status_code == 200
    kata_turn = response.json()["turns"][-1]
    assert kata_turn["ref_kind"] == "calibration"
    assert kata_turn["ref_id"] is not None


def test_unknown_mode_and_button_answer_422(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    bad_mode = client.post(CONVERSATIONS, json={"mode": "nonsense"}, headers=headers)
    assert bad_mode.status_code == 422
    conversation = _start(client, headers, "assistant")
    bad_button = _turn(client, headers, conversation["id"], {"button": "nonsense"})
    assert bad_button.status_code == 422


def test_button_without_needed_concept_answers_422_and_stores_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation = _start(client, headers, "assistant")
    response = _turn(client, headers, conversation["id"], {"button": "report", "text": "x"})
    assert response.status_code == 422
    turns = _count(
        db, "SELECT count(*) FROM study_turns WHERE conversation_id = %s", (conversation["id"],)
    )
    assert turns == 0


def test_explain_back_on_invisible_concept_answers_404_and_stores_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    bob_id, _ = bearer_and_user(db, "bob")
    _, headers_a = bearer_and_user(db, "alice")
    concept = _concept(db, "Secret")
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, "
            "identity_key, owner_user_id) VALUES (%s, 'q', 'a', 'core', 'recall', 'k2', %s)",
            (concept, bob_id),
        )
    conversation = _start(client, headers_a, "assistant")
    response = _turn(
        client,
        headers_a,
        conversation["id"],
        {"button": "explain_back", "concept_id": concept, "text": "cells divide"},
    )
    assert response.status_code == 404
    turns = _count(
        db, "SELECT count(*) FROM study_turns WHERE conversation_id = %s", (conversation["id"],)
    )
    assert turns == 0


def test_mode_buttons_write_no_kg_rows(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    concept = _concept(db, "Cell")
    _point(db, concept)
    before = _count(db, "SELECT count(*) FROM kg_points", ())
    conversation = _start(client, headers, "assistant")
    for body in (
        {"button": "quiz"},
        {"button": "daily"},
        {"button": "report", "concept_id": concept, "text": "wrong"},
    ):
        assert _turn(client, headers, conversation["id"], body).status_code == 200
    assert _count(db, "SELECT count(*) FROM kg_points", ()) == before


def test_other_user_cannot_read_or_post(client: TestClient, db: ScratchDatabase) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    conversation = _start(client, headers_a, "assistant")
    read = client.get(f"{CONVERSATIONS}/{conversation['id']}", headers=headers_b)
    assert read.status_code == 404
    posted = _turn(client, headers_b, conversation["id"], {"text": "hi"})
    assert posted.status_code == 404
    turns = _count(
        db, "SELECT count(*) FROM study_turns WHERE conversation_id = %s", (conversation["id"],)
    )
    assert turns == 0
