"""Assistant free text (task-13): the tutor prompt, the kata turn on reply, the route and isolation."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.jobs.queue import get_job
from kata_core.study.asks import ASSISTANT, Ask, ask_from_job
from kata_core.study.assistant import (
    AssistantLimits,
    ConversationNotFound,
    TurnInput,
    get_conversation,
    post_turn,
    start_conversation,
)
from kata_core.study.assistant_reply import apply_reply, queue_reply
from kata_core.study.known import set_known
from kata_core.study.lines import parse_reply
from kata_core.study.prompts import LINE_FIELDS, SELECTION_CHAR_CAP
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase
from fakes.study_replies import ASSISTANT_REPLY

CONVERSATIONS = "/v1/study/assistant/conversations"
LIMITS = AssistantLimits(
    selection_max_chars=20000, calibration_max_questions=5, calibration_minutes=10
)
NOW = datetime(2026, 1, 1, tzinfo=UTC)


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _seed(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Cell requires Membrane; each has one visible point so both are listed."""
    ids: dict[str, int] = {}
    for name in ("Cell", "Membrane"):
        row = conn.execute(
            "INSERT INTO kg_concepts (name, norm_name) VALUES (%s, %s) RETURNING id",
            (name, name.lower()),
        ).fetchone()
        assert row is not None
        ids[name.lower()] = int(row[0])
        conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
            "VALUES (%s, 'q', 'a', 'core', 'recall', %s)",
            (ids[name.lower()], f"k-{name.lower()}"),
        )
    conn.execute(
        "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) VALUES (%s, %s, 'requires')",
        (ids["cell"], ids["membrane"]),
    )
    return ids


def _queue_turn(
    conn: psycopg.Connection[Any], user: int, conversation: int, selection: str, concept: int | None
) -> Ask:
    job_id = queue_reply(conn, user, conversation, "Cells", selection, concept)
    job = get_job(conn, job_id, user)
    assert job is not None
    return ask_from_job(job)


def _reply(conn: psycopg.Connection[Any], ask: Ask, reply: str) -> None:
    apply_reply(conn, ask, parse_reply(reply, LINE_FIELDS[ASSISTANT]).lines)


def _kata_turns(conn: psycopg.Connection[Any], user: int, conversation: int) -> list[Any]:
    return [
        turn for turn in get_conversation(conn, user, conversation).turns if turn.role == "kata"
    ]


def test_prompt_holds_title_capped_selection_and_known_anchor(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn)
        set_known(conn, alice, ids["membrane"], "known", "confirmed", None, "seed")
        conversation = start_conversation(conn, alice, "assistant", "https://e.test/a", "Cells")
        ask = _queue_turn(conn, alice, conversation, "s" * (SELECTION_CHAR_CAP + 40), ids["cell"])
    assert ask.purpose == ASSISTANT
    assert ask.ref_ids == {"conversation": conversation}
    assert "Page title: Cells" in ask.prompt
    assert "Related concepts: Membrane" in ask.prompt
    assert f"Selected text: {'s' * SELECTION_CHAR_CAP}\n" in ask.prompt
    assert "s" * (SELECTION_CHAR_CAP + 1) not in ask.prompt


def test_reply_stores_one_kata_turn_linked_to_the_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        ask = _queue_turn(conn, alice, conversation, "", None)
        _reply(conn, ask, ASSISTANT_REPLY)
        kata = _kata_turns(conn, alice, conversation)
    assert len(kata) == 1
    assert kata[0].text == "A lease is a timed claim on a job that a worker must renew."
    assert kata[0].ask_id == ask.job_id


def test_reply_without_a_reply_line_stores_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        ask = _queue_turn(conn, alice, conversation, "", None)
        _reply(conn, ask, "garbage without a line\n")
        assert _kata_turns(conn, alice, conversation) == []


def test_other_user_cannot_post_a_free_text_turn(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        bob = _user(conn, "bob")
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        turn = TurnInput(text="hi", selection="", page_url="", button=None, concept_id=None)
        with pytest.raises(ConversationNotFound):
            post_turn(conn, bob, conversation, turn, NOW, LIMITS)


def test_free_text_turn_over_the_route_carries_its_ask_and_the_reply_follows(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    started = client.post(
        CONVERSATIONS, json={"mode": "assistant", "page_title": "Cells"}, headers=headers
    )
    assert started.status_code == 201
    conversation_id = started.json()["id"]
    posted = client.post(
        f"{CONVERSATIONS}/{conversation_id}/turns",
        json={"text": "what is a lease?"},
        headers=headers,
    )
    assert posted.status_code == 200
    ask_id = posted.json()["turns"][0]["ask_id"]
    assert ask_id is not None
    with db.connect() as conn:
        job = get_job(conn, ask_id, _user_id(conn, "alice"))
        assert job is not None and job.status == "queued"
        _reply(conn, ask_from_job(job), ASSISTANT_REPLY)
    fetched = client.get(f"{CONVERSATIONS}/{conversation_id}", headers=headers)
    kata = [turn for turn in fetched.json()["turns"] if turn["role"] == "kata"]
    assert [turn["ask_id"] for turn in kata] == [ask_id]


def test_other_user_gets_404_on_a_free_text_turn_over_the_route(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, alice_headers = bearer_and_user(db, "alice")
    started = client.post(
        CONVERSATIONS, json={"mode": "assistant", "page_title": "Cells"}, headers=alice_headers
    )
    assert started.status_code == 201
    conversation_id = started.json()["id"]
    _, bob_headers = bearer_and_user(db, "bob")
    posted = client.post(
        f"{CONVERSATIONS}/{conversation_id}/turns",
        json={"text": "what is a lease?"},
        headers=bob_headers,
    )
    assert posted.status_code == 404


def _user_id(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("SELECT id FROM users WHERE name = %s", (name,)).fetchone()
    assert row is not None
    return int(row[0])
