"""Turn API answers a tutor check question (task-5): grade ask, isolation, 409 and retry rules."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.jobs.queue import get_job
from kata_core.study.asks import ASSISTANT, CHECK_GRADE, STUDY_ASK_KIND, Ask, ask_from_job
from kata_core.study.assistant import start_conversation
from kata_core.study.assistant_reply import apply_reply as apply_assistant_reply
from kata_core.study.assistant_reply import queue_reply
from kata_core.study.lines import parse_reply
from kata_core.study.prompts import LINE_FIELDS
from kata_core.study.tutor_check import apply_reply as apply_grade
from support.concepts import seed_concept
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

CONVERSATIONS = "/v1/study/assistant/conversations"
REPLY_TEXT = "A lease is a timed claim the page describes."
CHECK_QUESTION = "What holds the cell together?"
ANSWER = "a membrane"
REASON = "the membrane holds it"


def _user_id(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _conversation_with_check(db: ScratchDatabase, name: str) -> tuple[int, int]:
    """Give the user `name` (already created) a conversation with a tutor check; return both ids."""
    user = _user_id(db, name)
    with db.connect() as conn:
        concept = seed_concept(conn, f"Cell {name}", user)
        conversation = start_conversation(conn, user, "assistant", "", "Cells")
        job_id = queue_reply(conn, user, conversation, "Cells", "what is a lease?", "", concept, 0)
        job = get_job(conn, job_id, user)
        assert job is not None
        reply = f"REPLY|{REPLY_TEXT}\nCHECK|1|{CHECK_QUESTION}\n"
        apply_assistant_reply(
            conn, ask_from_job(job), parse_reply(reply, LINE_FIELDS[ASSISTANT]).lines
        )
        row = conn.execute(
            "SELECT id FROM study_turns WHERE conversation_id = %s AND ref_kind = 'tutor_check'",
            (conversation,),
        ).fetchone()
    assert row is not None
    return conversation, int(row[0])


def _start(client: TestClient, headers: dict[str, str]) -> int:
    response = client.post(CONVERSATIONS, json={"mode": "assistant"}, headers=headers)
    assert response.status_code == 201
    return int(response.json()["id"])


def _answer(
    client: TestClient, headers: dict[str, str], conversation: int, check_turn: int, text: str
) -> Any:
    return client.post(
        f"{CONVERSATIONS}/{conversation}/turns",
        json={"text": text, "check_turn_id": check_turn},
        headers=headers,
    )


def _state(db: ScratchDatabase, conversation: int) -> tuple[int, int]:
    """(turns stored in the conversation, study ask jobs queued), to show nothing was written."""
    with db.connect() as conn:
        turns = conn.execute(
            "SELECT count(*) FROM study_turns WHERE conversation_id = %s", (conversation,)
        ).fetchone()
        jobs = conn.execute(
            "SELECT count(*) FROM jobs WHERE kind = %s", (STUDY_ASK_KIND,)
        ).fetchone()
    assert turns is not None and jobs is not None
    return int(turns[0]), int(jobs[0])


def _asks(db: ScratchDatabase) -> list[Ask]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, user_id FROM jobs WHERE kind = %s ORDER BY id", (STUDY_ASK_KIND,)
        ).fetchall()
        asks = [get_job(conn, int(row[0]), int(row[1])) for row in rows]
    return [ask_from_job(job) for job in asks if job is not None]


def _grade_job(db: ScratchDatabase, conversation: int) -> int:
    """The ask id on the latest user turn of the conversation: the grade ask of the answer."""
    with db.connect() as conn:
        row = conn.execute(
            "SELECT ask_id FROM study_turns WHERE conversation_id = %s AND role = 'user' "
            "AND ask_id IS NOT NULL ORDER BY id DESC LIMIT 1",
            (conversation,),
        ).fetchone()
    assert row is not None
    return int(row[0])


def _grade(db: ScratchDatabase, conversation: int, reply: str) -> None:
    """Apply `reply` to the grade ask of the conversation's latest answer, as the job would."""
    job_id = _grade_job(db, conversation)
    with db.connect() as conn:
        row = conn.execute("SELECT user_id FROM jobs WHERE id = %s", (job_id,)).fetchone()
        assert row is not None
        job = get_job(conn, job_id, int(row[0]))
        assert job is not None
        apply_grade(conn, ask_from_job(job), parse_reply(reply, LINE_FIELDS[CHECK_GRADE]).lines)
        conn.execute("UPDATE jobs SET status = 'done' WHERE id = %s", (job_id,))


def _set_job_status(db: ScratchDatabase, conversation: int, status: str) -> None:
    with db.connect() as conn:
        conn.execute(
            "UPDATE jobs SET status = %s WHERE id = %s", (status, _grade_job(db, conversation))
        )


def test_answer_with_check_turn_queues_one_grade_ask_and_no_tutor_reply_ask(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation, check_turn = _conversation_with_check(db, "alice")
    before = [ask.purpose for ask in _asks(db)]

    response = _answer(client, headers, conversation, check_turn, ANSWER)

    assert response.status_code == 200
    after = [ask.purpose for ask in _asks(db)]
    assert after[len(before) :] == [CHECK_GRADE]


def test_applied_grade_puts_the_verdict_turn_in_the_conversation(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation, check_turn = _conversation_with_check(db, "alice")
    _answer(client, headers, conversation, check_turn, ANSWER)

    _grade(db, conversation, f"GRADE|correct|{REASON}\n")

    body = client.get(f"{CONVERSATIONS}/{conversation}", headers=headers).json()
    grade_job = _grade_job(db, conversation)
    verdicts = [t for t in body["turns"] if t["role"] == "kata" and t["ask_id"] == grade_job]
    assert len(verdicts) == 1
    assert REASON in verdicts[0]["text"]


def test_check_turn_of_another_user_answers_404_and_writes_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    bearer_and_user(db, "bob")
    _, bob_check = _conversation_with_check(db, "bob")
    alice_conversation = _start(client, headers)
    before = _state(db, alice_conversation)

    response = _answer(client, headers, alice_conversation, bob_check, ANSWER)

    assert response.status_code == 404
    assert _state(db, alice_conversation) == before


def test_check_turn_of_another_conversation_answers_404_and_writes_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    _, check_turn = _conversation_with_check(db, "alice")
    other = _start(client, headers)
    before = _state(db, other)

    response = _answer(client, headers, other, check_turn, ANSWER)

    assert response.status_code == 404
    assert _state(db, other) == before


def test_turn_that_is_not_a_tutor_check_answers_404_and_writes_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation, _ = _conversation_with_check(db, "alice")
    plain = client.post(
        f"{CONVERSATIONS}/{conversation}/turns", json={"text": "just a note"}, headers=headers
    ).json()["turns"][-1]
    before = _state(db, conversation)

    response = _answer(client, headers, conversation, int(plain["id"]), ANSWER)

    assert response.status_code == 404
    assert _state(db, conversation) == before


def test_second_answer_while_the_first_is_pending_answers_409_and_writes_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation, check_turn = _conversation_with_check(db, "alice")
    assert _answer(client, headers, conversation, check_turn, ANSWER).status_code == 200
    before = _state(db, conversation)

    response = _answer(client, headers, conversation, check_turn, "a wall")

    assert response.status_code == 409
    assert _state(db, conversation) == before


def test_second_answer_after_the_verdict_answers_409_and_writes_nothing(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation, check_turn = _conversation_with_check(db, "alice")
    assert _answer(client, headers, conversation, check_turn, ANSWER).status_code == 200
    _grade(db, conversation, f"GRADE|correct|{REASON}\n")
    before = _state(db, conversation)

    response = _answer(client, headers, conversation, check_turn, "a wall")

    assert response.status_code == 409
    assert _state(db, conversation) == before


def test_new_answer_is_accepted_after_a_failed_grade_ask(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation, check_turn = _conversation_with_check(db, "alice")
    assert _answer(client, headers, conversation, check_turn, ANSWER).status_code == 200
    _set_job_status(db, conversation, "failed")

    response = _answer(client, headers, conversation, check_turn, "a wall")

    assert response.status_code == 200


def test_new_answer_is_accepted_after_a_reply_that_gave_no_verdict(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation, check_turn = _conversation_with_check(db, "alice")
    assert _answer(client, headers, conversation, check_turn, ANSWER).status_code == 200
    _grade(db, conversation, "")
    _set_job_status(db, conversation, "done")

    response = _answer(client, headers, conversation, check_turn, "a wall")

    assert response.status_code == 200


@pytest.mark.parametrize(
    "body", [{"button": "quiz"}, {"button": "report", "concept_id": 1}], ids=["quiz", "report"]
)
def test_button_with_check_turn_answers_422_and_writes_nothing(
    client: TestClient, db: ScratchDatabase, body: dict[str, Any]
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation, check_turn = _conversation_with_check(db, "alice")
    before = _state(db, conversation)

    response = client.post(
        f"{CONVERSATIONS}/{conversation}/turns",
        json={**body, "check_turn_id": check_turn},
        headers=headers,
    )

    assert response.status_code == 422
    assert _state(db, conversation) == before


@pytest.mark.parametrize("text", ["", "   "], ids=["empty", "spaces"])
def test_blank_text_with_check_turn_answers_422_and_writes_nothing(
    client: TestClient, db: ScratchDatabase, text: str
) -> None:
    _, headers = bearer_and_user(db, "alice")
    conversation, check_turn = _conversation_with_check(db, "alice")
    before = _state(db, conversation)

    response = _answer(client, headers, conversation, check_turn, text)

    assert response.status_code == 422
    assert _state(db, conversation) == before
