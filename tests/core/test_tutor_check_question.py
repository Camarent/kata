"""Tutor check question (task-3): the REPLY gap line, the CHECK line, the tutor_check turn stored."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.jobs.queue import get_job
from kata_core.study.asks import ASSISTANT, Ask, ask_from_job
from kata_core.study.assistant import AssistantLimits, start_conversation
from kata_core.study.assistant_reply import apply_reply, queue_reply
from kata_core.study.lines import parse_reply
from kata_core.study.prompts import (
    DATA_BEGIN,
    LINE_FIELDS,
    LINE_FORMAT,
    AssistantParts,
    build_assistant_prompt,
    fit_assistant_prompt,
)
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
REPLY_LINE = "REPLY|A lease is a timed claim. The page says so: lease line."


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _queue_turn(
    conn: psycopg.Connection[Any], user: int, conversation: int, concept: int | None
) -> Ask:
    job_id = queue_reply(conn, user, conversation, "Cells", "what is a lease?", "", concept, 0)
    job = get_job(conn, job_id, user)
    assert job is not None
    return ask_from_job(job)


def _reply(conn: psycopg.Connection[Any], ask: Ask, reply: str) -> None:
    apply_reply(conn, ask, parse_reply(reply, LINE_FIELDS[ASSISTANT]).lines)


def _kata_rows(conn: psycopg.Connection[Any], conversation: int) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT text, ref_kind, ref_id, ask_id FROM study_turns "
        "WHERE conversation_id = %s AND role = 'kata' ORDER BY id",
        (conversation,),
    ).fetchall()


def _parts(check_concepts: list[tuple[str, str]] | None = None) -> AssistantParts:
    return AssistantParts(
        page_title="Cells",
        question="what is a lease?",
        selection="",
        anchors=["Membrane"],
        check_concepts=check_concepts or [],
    )


def _prompt(check_concepts: list[tuple[str, str]]) -> str:
    return build_assistant_prompt(_parts(check_concepts))


def test_prompt_asks_for_the_gap_and_one_check_question_on_a_listed_concept() -> None:
    prompt = _prompt([("1", "Cell"), ("2", "Membrane")])
    assert "name the gap in the learner understanding" in prompt
    assert "one check question on one check concept, by its number" in prompt
    assert "CHECK|<concept number>|<check question>" in prompt
    assert "Check concepts: 1: Cell; 2: Membrane" in prompt


def test_prompt_without_check_concepts_lists_none() -> None:
    assert "Check concepts:" not in _prompt([])


def test_check_concepts_are_dropped_from_the_end_to_fit_the_budget() -> None:
    long_names = [(str(label), "Cell wall structure " * 20) for label in range(1, 9)]
    fixed = build_assistant_prompt(_parts())
    budget = json_bytes(fixed) + 40
    prompt = build_assistant_prompt(_parts(long_names), budget=budget)
    assert json_bytes(prompt) <= budget
    assert "Check concepts:" not in prompt
    assert "Related concepts: Membrane" in prompt


def test_fit_reports_the_check_labels_it_kept_in_order() -> None:
    names = [(str(label), "Cell wall structure") for label in range(1, 9)]
    fixed = build_assistant_prompt(_parts())
    budget = json_bytes(fixed) + 200
    prompt, kept = fit_assistant_prompt(_parts(names), budget=budget)
    assert 0 < kept < len(names)
    listed = [label for label, _ in names if f"{label}: Cell wall structure" in prompt]
    assert listed == [str(label) for label in range(1, kept + 1)]


# Each part of the budget order, named by a token that is in the prompt until the part is dropped
# or cut away. The oldest turn goes first, then the paragraph and the selection, then the last
# mistake, point, page name and check concept.
BUDGET_ORDER = (
    "OldTurnOne",
    "NewTurnTwo",
    "ParagraphWords",
    "SelectedWords",
    "MistakeTwo",
    "PointTwoQ",
    "NameTwo",
    "CheckTwo",
)


def test_budget_drops_the_parts_one_byte_at_a_time_in_the_documented_order() -> None:
    parts = AssistantParts(
        page_title="Cells",
        question="what is a lease?",
        selection="SelectedWords are cut to fit the budget",
        anchors=["Membrane"],
        earlier_turns=[("learner", "OldTurnOne is asked first"), ("kata", "NewTurnTwo")],
        page_concepts=["NameOne", "NameTwo"],
        points=[("PointOneQ", "PointOneA"), ("PointTwoQ", "PointTwoA")],
        mistakes=[("MistakeOne", "asked a", "wrong a"), ("MistakeTwo", "asked b", "wrong b")],
        paragraph="ParagraphWords are cut after the selection",
        check_concepts=[("1", "CheckOne"), ("2", "CheckTwo")],
    )
    full = json_bytes(build_assistant_prompt(parts))
    # The budget at which each token first leaves the prompt, scanning down one byte at a time.
    vanished: dict[str, int] = {}
    for budget in range(full, -1, -1):
        prompt = build_assistant_prompt(parts, budget=budget)
        for token in BUDGET_ORDER:
            if token not in prompt:
                vanished.setdefault(token, budget)
    assert set(vanished) == set(BUDGET_ORDER)
    budgets = [vanished[token] for token in BUDGET_ORDER]
    assert all(earlier > later for earlier, later in zip(budgets, budgets[1:]))


def test_page_versus_general_knowledge_instruction_sits_next_to_the_reply_format() -> None:
    prompt = _prompt([("1", "Cell")])
    reply_instruction = "Write one REPLY line"
    reply_format = "Line format: REPLY|"
    assert prompt.index(reply_instruction) < prompt.index(reply_format)
    between = prompt[prompt.index(reply_instruction) : prompt.index(reply_format)]
    assert "the answer comes from the page data or from general knowledge" in between
    assert "quote the page line" in between
    assert LINE_FORMAT in prompt
    assert prompt.index("general knowledge") < prompt.index(DATA_BEGIN)


def test_reply_and_valid_check_store_a_tutor_check_turn_after_the_reply(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        cell = seed_concept(conn, "Cell", alice)
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        ask = _queue_turn(conn, alice, conversation, cell)
        _reply(conn, ask, f"{REPLY_LINE}\nCHECK|1|What holds the cell together?\n")
        rows = _kata_rows(conn, conversation)
    assert rows == [
        ("A lease is a timed claim. The page says so: lease line.", None, None, ask.job_id),
        ("What holds the cell together?", "tutor_check", cell, ask.job_id),
    ]


@pytest.mark.parametrize(
    "check_line",
    [
        pytest.param("CHECK|9|What is a membrane?", id="unlisted-label"),
        pytest.param("CHECK|1|   ", id="blank-question"),
        pytest.param("", id="no-check-line"),
    ],
)
def test_unlisted_label_blank_question_or_no_check_stores_only_the_reply(
    db: ScratchDatabase, check_line: str
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        cell = seed_concept(conn, "Cell", alice)
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        ask = _queue_turn(conn, alice, conversation, cell)
        _reply(conn, ask, f"{REPLY_LINE}\n{check_line}")
        rows = _kata_rows(conn, conversation)
    assert [row[1] for row in rows] == [None]


def test_two_check_lines_store_one_check_turn(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        cell = seed_concept(conn, "Cell", alice)
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        ask = _queue_turn(conn, alice, conversation, cell)
        _reply(conn, ask, f"{REPLY_LINE}\nCHECK|1|first question?\nCHECK|1|second question?\n")
        rows = _kata_rows(conn, conversation)
    checks = [row for row in rows if row[1] == "tutor_check"]
    assert [row[0] for row in checks] == ["first question?"]
    assert len(rows) == 2


def test_check_without_reply_stores_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        cell = seed_concept(conn, "Cell", alice)
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        ask = _queue_turn(conn, alice, conversation, cell)
        _reply(conn, ask, "CHECK|1|What holds the cell together?\n")
        assert _kata_rows(conn, conversation) == []


def test_check_label_the_prompt_dropped_stores_nothing(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = Config({"relay": {"max_chunk_bytes": 2_000}})
    monkeypatch.setattr("kata_core.study.assistant_reply.process_config", lambda: cfg)
    with db.connect() as conn:
        alice = _user(conn, "alice")
        cell = seed_concept(conn, "C" * 2_500, alice)
        conversation = start_conversation(conn, alice, "assistant", "", "Cells")
        ask = _queue_turn(conn, alice, conversation, cell)
        assert "Check concepts:" not in ask.prompt
        _reply(conn, ask, f"{REPLY_LINE}\nCHECK|1|What holds the cell together?\n")
        rows = _kata_rows(conn, conversation)
    assert [row[1] for row in rows] == [None]
