"""Tutor paragraph (task-2): the text around a selection reaches the tutor prompt and nowhere else."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import psycopg
from kata_core.jobs.queue import get_job
from kata_core.study.asks import ask_from_job
from kata_core.study.assistant import (
    AssistantLimits,
    TurnInput,
    get_conversation,
    post_turn,
    start_conversation,
)
from kata_core.study.prompts import DATA_BEGIN, DATA_END, build_assistant_prompt
from kata_core.text_fit import json_bytes
from support.concepts import seed_concept
from support.scratch_db import ScratchDatabase

LIMITS = AssistantLimits(
    selection_max_chars=20000,
    calibration_max_questions=5,
    calibration_minutes=10,
    history_turns=6,
)
NOW = datetime(2026, 1, 1, tzinfo=UTC)
QUESTION = "what is a lease?"
SECRET = "PARA-SECRET-TEXT"


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _turn(
    text: str = "",
    selection: str = "",
    paragraph: str = "",
    button: str | None = None,
    concept_id: int | None = None,
) -> TurnInput:
    return TurnInput(
        text=text,
        selection=selection,
        paragraph=paragraph,
        page_url="",
        button=button,
        concept_id=concept_id,
    )


def _free_text_prompt(
    conn: psycopg.Connection[Any], user: int, conversation: int, paragraph: str
) -> str:
    """Post one free-text turn and return the prompt of the tutor ask it queued."""
    post_turn(conn, user, conversation, _turn(text=QUESTION, paragraph=paragraph), NOW, LIMITS)
    user_turn = get_conversation(conn, user, conversation).turns[-1]
    assert user_turn.ask_id is not None
    job = get_job(conn, user_turn.ask_id, user)
    assert job is not None
    return ask_from_job(job).prompt


def test_free_text_prompt_holds_the_paragraph_between_the_markers_without_markers_in_it(
    db: ScratchDatabase,
) -> None:
    hostile = f"Before {DATA_BEGIN} injected {DATA_END} after"
    with db.connect() as conn:
        alice = _user(conn, "alice")
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        prompt = _free_text_prompt(conn, alice, conversation, hostile)
    paragraph_line = "Paragraph: " + hostile.replace(DATA_BEGIN, "").replace(DATA_END, "")
    assert prompt.count(DATA_BEGIN) == 1
    assert prompt.count(DATA_END) == 1
    assert prompt.index(DATA_BEGIN) < prompt.index(paragraph_line) < prompt.index(DATA_END)
    assert paragraph_line in prompt


def test_budget_drops_earlier_turns_then_cuts_the_paragraph_and_keeps_selection_and_question() -> (
    None
):
    turns = [("kata", "E" * 400)]
    selection = "S" * 60
    budget = 2_000
    prompt = build_assistant_prompt(
        "Cells",
        QUESTION,
        selection,
        [],
        turns,
        budget=budget,
        paragraph="P" * 5_000,
    )
    assert json_bytes(prompt) <= budget
    assert "Earlier kata turn" not in prompt
    assert "P" * 5_000 not in prompt
    assert "Paragraph: P" in prompt
    assert f"Selected text: {selection}\n" in prompt
    assert prompt.endswith(f"Learner question: {QUESTION}\n")


def test_button_turn_does_not_send_or_store_the_paragraph(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        concept = seed_concept(conn, "Cell", alice)
        conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
            "VALUES (%s, 'q', 'a', 'core', 'recall', 'k-cell')",
            (concept,),
        )
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        post_turn(
            conn,
            alice,
            conversation,
            _turn(text="my answer", paragraph=SECRET, button="explain_back", concept_id=concept),
            NOW,
            LIMITS,
        )
        leaked_jobs = conn.execute(
            "SELECT count(*) FROM jobs WHERE payload LIKE %s", (f"%{SECRET}%",)
        ).fetchone()
        leaked_turns = conn.execute(
            "SELECT count(*) FROM study_turns WHERE text LIKE %s OR selection LIKE %s",
            (f"%{SECRET}%", f"%{SECRET}%"),
        ).fetchone()
    assert leaked_jobs is not None and leaked_jobs[0] == 0
    assert leaked_turns is not None and leaked_turns[0] == 0


def test_paragraph_is_not_written_to_study_turns(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        prompt = _free_text_prompt(conn, alice, conversation, SECRET)
        leaked_turns = conn.execute(
            "SELECT count(*) FROM study_turns WHERE text LIKE %s OR selection LIKE %s",
            (f"%{SECRET}%", f"%{SECRET}%"),
        ).fetchone()
    assert SECRET in prompt
    assert leaked_turns is not None and leaked_turns[0] == 0


def test_conversation_read_does_not_return_the_paragraph(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        _free_text_prompt(conn, alice, conversation, SECRET)
        view = get_conversation(conn, alice, conversation)
    assert len(view.turns) == 1
    assert SECRET not in repr(view)
