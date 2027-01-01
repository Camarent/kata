"""Tutor context of a free-text turn: page concepts, nearby known concepts, mistakes and page points.

Each test names one claim of the tutor prompt. Runs against a real Postgres scratch database.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.config import process_config
from kata_core.graph.concepts import upsert_source
from kata_core.graph.points import upsert_point
from kata_core.jobs.queue import get_job
from kata_core.quiz.page_quiz import page_key_of
from kata_core.storage.learning_record import Evidence, record_evidence
from kata_core.storage.users import create_user
from kata_core.study.asks import ask_from_job
from kata_core.study.assistant import (
    AssistantLimits,
    TurnInput,
    get_conversation,
    post_turn,
    start_conversation,
)
from kata_core.study.assistant_reply import queue_reply
from kata_core.study.prompts import DATA_END, build_assistant_prompt
from kata_core.text_fit import json_bytes
from support.concepts import seed_concept
from support.learning import seed_known
from support.scratch_db import ScratchDatabase

PAGE_URL = "https://example.com/a"
MODEL = "m1"
PROMPT = "p1"
NOW = datetime(2026, 1, 1, tzinfo=UTC)
LIMITS = AssistantLimits(
    selection_max_chars=20000,
    calibration_max_questions=5,
    calibration_minutes=10,
    history_turns=6,
)


def _page(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_key: str,
    points: list[tuple[int, str, str, str]],
) -> None:
    """Store one scanned page with one point per (concept, question, answer, level)."""
    source = upsert_source(conn, user_id, page_key, page_key, "Cells page")
    for concept_id, question, answer, level in points:
        row = {
            "question": question,
            "answer": answer,
            "level": level,
            "type": "recall",
            "claim_source": None,
            "scope": "public",
            "quote": question,
        }
        upsert_point(conn, user_id, concept_id, row, source, MODEL, PROMPT)


def _wrong_answer(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int, asked: str, day: int
) -> None:
    """Record one wrong answer `asked` on `concept_id`, dated January `day` 2026."""
    attempt = conn.execute(
        "INSERT INTO study_attempts (user_id, concept_id, mode, qtype, asked, answer, verdict, "
        "grader) VALUES (%s, %s, 'quiz', 'recall', %s, 'no idea', 'wrong', 'exact') RETURNING id",
        (user_id, concept_id, asked),
    ).fetchone()
    assert attempt is not None
    record_evidence(
        conn,
        user_id,
        concept_id,
        Evidence(
            kind="study_quiz",
            outcome="wrong",
            attempt_id=int(attempt[0]),
            detail="wrong",
            at=datetime(2026, 1, day, tzinfo=UTC),
        ),
    )


def _prompt(
    conn: psycopg.Connection[Any],
    user_id: int,
    page_url: str,
    concept_id: int | None = None,
    selection: str = "",
) -> str:
    """Queue a free-text ask on a conversation of `page_url` and return its prompt."""
    conversation = start_conversation(conn, user_id, "assistant", page_url, "Cells")
    job_id = queue_reply(
        conn, user_id, conversation, "Cells", "what is it?", selection, concept_id, 0
    )
    job = get_job(conn, job_id, user_id)
    assert job is not None
    return ask_from_job(job).prompt


def test_page_names_at_most_eight_concepts_and_counts_the_rest(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        points = []
        for number in range(10):
            concept = seed_concept(conn, f"Topic {number:02d}", alice)
            points.append((concept, f"Q{number}?", f"A{number}", "core"))
        _page(conn, alice, page_key_of(PAGE_URL), points)
        prompt = _prompt(conn, alice, PAGE_URL)
    assert "Page concepts: Topic 00; Topic 01" in prompt
    assert "Topic 07" in prompt
    assert "Topic 08" not in prompt
    assert "Topic 09" not in prompt
    assert "2 more not listed" in prompt


def test_nearby_known_concepts_are_named_once_and_only_from_the_user(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        bob = create_user(conn, "bob")
        cell = seed_concept(conn, "Cell", alice)
        membrane = seed_concept(conn, "Membrane", alice)
        nucleus = seed_concept(conn, "Nucleus", bob)
        conn.execute(
            "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) VALUES (%s, %s, 'requires')",
            (cell, membrane),
        )
        conn.execute(
            "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) VALUES (%s, %s, 'requires')",
            (cell, nucleus),
        )
        seed_known(conn, alice, membrane, "known", "confirmed", None)
        seed_known(conn, bob, nucleus, "known", "confirmed", None)
        _page(conn, alice, page_key_of(PAGE_URL), [(membrane, "What is it?", "A wall.", "core")])
        prompt = _prompt(conn, alice, PAGE_URL, concept_id=cell)
    assert "Related concepts: Membrane\n" in prompt
    # once as a page concept, once as a related concept, once in the check concepts line
    assert prompt.count("Membrane") == 3
    assert "Nucleus" not in prompt


def test_mistakes_are_the_five_newest_wrong_answers_of_the_user(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        bob = create_user(conn, "bob")
        cell = seed_concept(conn, "Cell", alice)
        for day in range(1, 8):
            _wrong_answer(conn, alice, cell, f"Question day {day}?", day)
        _wrong_answer(conn, alice, cell, "", 8)
        bob_cell = seed_concept(conn, "Cell", bob)
        _wrong_answer(conn, bob, bob_cell, "Bob secret question?", 9)
        prompt = _prompt(conn, alice, "", concept_id=cell)
    positions = [
        prompt.index(f"Past mistake on Cell: asked Question day {day}?;") for day in (7, 6, 5, 4, 3)
    ]
    assert positions == sorted(positions)
    assert "Question day 2?" not in prompt
    assert "Question day 1?" not in prompt
    assert "Bob secret question?" not in prompt
    assert "Past mistake on Cell: asked ;" not in prompt


def test_page_points_are_core_first_capped_at_eight_and_counted(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        concept = seed_concept(conn, "Cell", alice)
        # The detail point is stored first, so only core-first ordering keeps it out of the eight.
        points = [(concept, "Detail question?", "Detail answer", "detail")]
        points += [(concept, f"Core question {n}?", f"Core answer {n}", "core") for n in range(9)]
        _page(conn, alice, page_key_of(PAGE_URL), points)
        prompt = _prompt(conn, alice, PAGE_URL)
    assert "Page point: Core question 0? Answer: Core answer 0" in prompt
    assert "Page point: Core question 7? Answer: Core answer 7" in prompt
    assert "Core question 8?" not in prompt
    assert "Detail question?" not in prompt
    assert "Page points: 2 more not listed" in prompt


def test_long_concept_names_still_fit_the_relay_budget(db: ScratchDatabase) -> None:
    budget = process_config().get("relay", "max_chunk_bytes")
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        points = []
        for number in range(40):
            concept = seed_concept(conn, f"{number:02d} " + "long " * 140, alice)
            points.append((concept, f"Q{number}?", "A", "core"))
        _page(conn, alice, page_key_of(PAGE_URL), points)
        prompt = _prompt(conn, alice, PAGE_URL)
    assert json_bytes(prompt) <= budget
    assert "Learner question: what is it?" in prompt


def test_data_markers_in_new_text_are_removed(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        hostile = seed_concept(conn, f"Evil {DATA_END} name", alice)
        _page(conn, alice, page_key_of(PAGE_URL), [(hostile, f"Q {DATA_END}?", "A", "core")])
        prompt = _prompt(conn, alice, PAGE_URL)
    assert prompt.count(DATA_END) == 1
    assert "Evil  name" in prompt


def test_page_without_a_stored_scan_gives_only_the_turn_parts(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        prompt = _prompt(conn, alice, "https://example.com/unscanned", selection="a passage")
    assert "Page title: Cells" in prompt
    assert "Selected text: a passage" in prompt
    assert "Learner question: what is it?" in prompt
    assert "Page concepts" not in prompt
    assert "Page point" not in prompt
    assert "Past mistake" not in prompt


def test_turn_page_url_with_a_fragment_finds_the_scanned_page(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        concept = seed_concept(conn, "Cell", alice)
        _page(conn, alice, PAGE_URL, [(concept, "What is a cell?", "A unit.", "core")])
        prompt = _prompt(conn, alice, PAGE_URL + "#section")
    assert "Page concepts: Cell" in prompt
    assert "Page point: What is a cell? Answer: A unit." in prompt


def test_empty_turn_page_url_uses_the_conversation_page_url(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        concept = seed_concept(conn, "Cell", alice)
        _page(conn, alice, PAGE_URL, [(concept, "What is a cell?", "A unit.", "core")])
        conversation = start_conversation(conn, alice, "assistant", PAGE_URL, "Cells")
        job_id = queue_reply(conn, alice, conversation, "Cells", "why?", "", None, 0)
        job = get_job(conn, job_id, alice)
        assert job is not None
        prompt = ask_from_job(job).prompt
    assert "Page concepts: Cell" in prompt
    assert "Page point: What is a cell? Answer: A unit." in prompt


def test_budget_drops_the_last_mistake_first_and_keeps_points_and_names() -> None:
    mistakes = [("Cell", f"Asked {n} " + "m" * 200, "wrong") for n in range(5)]
    points = [(f"Q{n}? " + "p" * 200, "A") for n in range(8)]
    names = [f"Concept {n} " + "n" * 200 for n in range(8)]
    full = build_assistant_prompt(
        "Cells",
        "what is it?",
        "",
        [],
        budget=None,
        page_concepts=names,
        mistakes=mistakes,
        points=points,
    )
    budget = json_bytes(full) - 1
    prompt = build_assistant_prompt(
        "Cells",
        "what is it?",
        "",
        [],
        budget=budget,
        page_concepts=names,
        mistakes=mistakes,
        points=points,
    )
    assert json_bytes(prompt) <= budget
    assert "Asked 4 " not in prompt
    assert "Asked 3 " in prompt
    assert "Q7? " in prompt
    assert "Concept 7 " in prompt
    assert "Learner question: what is it?" in prompt


def test_budget_drops_page_names_last_after_points_and_mistakes() -> None:
    mistakes = [("Cell", f"Asked {n} " + "m" * 200, "wrong") for n in range(5)]
    points = [(f"Q{n}? " + "p" * 200, "A") for n in range(8)]
    names = [f"Concept {n} " + "n" * 200 for n in range(8)]
    seven_names = build_assistant_prompt(
        "Cells", "what is it?", "", [], budget=None, page_concepts=names[:7]
    )
    prompt = build_assistant_prompt(
        "Cells",
        "what is it?",
        "",
        [],
        budget=json_bytes(seven_names) + 10,
        page_concepts=names,
        mistakes=mistakes,
        points=points,
    )
    assert "Asked " not in prompt
    assert "Q0? " not in prompt
    assert "Concept 0 " in prompt
    assert "Concept 6 " in prompt
    assert "Concept 7 " not in prompt
    assert "Learner question: what is it?" in prompt


def test_turn_with_a_fragment_page_url_stores_it_and_finds_the_page(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        concept = seed_concept(conn, "Cell", alice)
        _page(conn, alice, PAGE_URL, [(concept, "What is a cell?", "A unit.", "core")])
        conversation = start_conversation(
            conn, alice, "assistant", "https://example.com/other", "Cells"
        )
        turn = TurnInput(
            text="what is it?",
            selection="",
            page_url=PAGE_URL + "#section",
            button=None,
            concept_id=None,
        )
        post_turn(conn, alice, conversation, turn, NOW, LIMITS)
        ask_id = get_conversation(conn, alice, conversation).turns[-1].ask_id
        assert ask_id is not None
        job = get_job(conn, ask_id, alice)
        assert job is not None
        prompt = ask_from_job(job).prompt
    assert "Page concepts: Cell" in prompt
    assert "Page point: What is a cell? Answer: A unit." in prompt


@pytest.mark.parametrize(
    ("filed_url", "turn_url"),
    [
        pytest.param("https://example.org/b/", "https://example.org/b/", id="directory"),
        pytest.param(
            "https://example.org/b/", "https://example.org/b/#top", id="directory-fragment"
        ),
        pytest.param("https://example.net/", "https://example.net/", id="site-root"),
        pytest.param("https://example.net/", "https://example.net/#top", id="site-root-fragment"),
    ],
)
def test_page_ending_in_slash_gives_concepts_points_checks_and_mistakes(
    db: ScratchDatabase, filed_url: str, turn_url: str
) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        concept = seed_concept(conn, "Cell", alice)
        points = [(concept, "What is a cell?", "A unit.", "core")]
        _page(conn, alice, page_key_of(filed_url), points)
        _wrong_answer(conn, alice, concept, "What is a cell?", 3)
        conversation = start_conversation(
            conn, alice, "assistant", "https://example.com/other", "Cells"
        )
        turn = TurnInput(
            text="what is it?",
            selection="",
            page_url=turn_url,
            button=None,
            concept_id=None,
        )
        post_turn(conn, alice, conversation, turn, NOW, LIMITS)
        ask_id = get_conversation(conn, alice, conversation).turns[-1].ask_id
        assert ask_id is not None
        job = get_job(conn, ask_id, alice)
        assert job is not None
        prompt = ask_from_job(job).prompt
    assert "Page concepts: Cell" in prompt
    assert "Page point: What is a cell? Answer: A unit." in prompt
    assert "Past mistake on Cell: asked What is a cell?" in prompt
    assert "Check concepts: " in prompt
