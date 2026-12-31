"""One learning record: every writer's evidence reaches the record, and every reader shows one state.

Each writer is driven through its route or its public entry function, against a real migrated
Postgres. A model reply is a fixed line passed to the writer's public reply function, so no model
runs.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.jobs.queue import get_job
from kata_core.storage.concept_merges import record_merge
from kata_core.storage.concepts import create_concept
from kata_core.storage.exam_mode import insert_signal, mark_signal
from kata_core.storage.quiz import put_questions, put_source
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.study import explain_back, grading
from kata_core.study.asks import EXPLAIN_BACK, GRADE, ask_from_job
from kata_core.study.lines import parse_reply
from kata_core.study.project_check import record_project_check
from kata_core.study.prompts import LINE_FIELDS
from kata_core.trainer.course_gaps import gap_inputs
from kata_core.trainer.store import add_item_map, create_course, set_status
from support.learning import seed_known
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

KNOWN = "known"
LEARNING = "learning"
NEW = "new"
LABEL = "Mitochondrion"
WRONG_WORDS = "wrong words"
EXPLANATION = "A mitochondrion stores the genes of the cell."
LONG_AGO = "2000-01-01T00:00:00+00:00"


@dataclass(frozen=True)
class World:
    """One signed-in user with one public concept."""

    client: TestClient
    db: ScratchDatabase
    cfg: Config
    user: int
    headers: dict[str, str]
    topic: int
    concept: int


def _get(world: World, url: str) -> Any:
    response = world.client.get(url, headers=world.headers)
    assert response.status_code == 200, response.text
    return response.json()


def _send(world: World, method: str, url: str, body: Any = None, **headers: str) -> Any:
    response = world.client.request(method, url, json=body, headers={**world.headers, **headers})
    assert response.status_code in (200, 201, 202), response.text
    return response.json()


def _concept(db: ScratchDatabase, topic: int, label: str) -> int:
    with db.connect() as conn:
        return create_concept(conn, topic, label, owner_user_id=None)


@pytest.fixture
def world(client: TestClient, db: ScratchDatabase, cfg: Config) -> World:
    user, headers = bearer_and_user(db, "ana")
    with db.connect() as conn:
        topic = ensure_topic(conn, ensure_category(conn, "matrix"), "Cells", owner_user_id=None)
    return World(client, db, cfg, user, headers, topic, _concept(db, topic, LABEL))


def _point(world: World, *, priority: str = "core", due: bool = False) -> int:
    """A point of the concept that the user met on a page of their own. One per priority."""
    key = f"matrix-{priority}"
    with world.db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
            "VALUES (%s, %s, 'a', %s, 'recall', %s) RETURNING id",
            (world.concept, f"What makes ATP? ({priority})", priority, key),
        ).fetchone()
        assert row is not None
        point = int(row[0])
        source = conn.execute(
            "INSERT INTO kg_sources (user_id, page_key, url) "
            "VALUES (%s, %s, 'https://example.org') RETURNING id",
            (world.user, key),
        ).fetchone()
        assert source is not None
        conn.execute(
            "INSERT INTO kg_point_sources (point_id, source_id) VALUES (%s, %s)", (point, source[0])
        )
        if due:
            conn.execute(
                "INSERT INTO study_point_state (user_id, point_id, stability, difficulty, "
                "last_seen, next_review) VALUES (%s, %s, 2.0, 5.0, %s, %s)",
                (world.user, point, LONG_AGO, LONG_AGO),
            )
    return point


def _seed_known(world: World) -> None:
    with world.db.connect() as conn:
        seed_known(conn, world.user, world.concept, KNOWN, "confirmed", None)


def _grade(world: World, job_id: int, verdict: str) -> None:
    """Apply a model grade to the queued grade ask."""
    with world.db.connect() as conn:
        job = get_job(conn, job_id, world.user)
        assert job is not None
        lines = parse_reply(f"GRADE|{verdict}|off topic\n", LINE_FIELDS[GRADE]).lines
        grading.apply_reply(conn, ask_from_job(job), lines)


def _page_mark(world: World, correct: bool) -> None:
    _send(world, "PUT", f"/concepts/{world.concept}/mark", {"state": KNOWN})


def _source_quiz(world: World, correct: bool) -> None:
    question = {
        "question": "What makes ATP?",
        "choices": ["The mitochondrion", "The wall"],
        "answer_index": 0,
        "quote": "The mitochondrion makes ATP.",
    }
    with world.db.connect() as conn:
        source = put_source(conn, "https://example.org/cells", 1, "CC0", None, "matrix-sha")
        put_questions(conn, source, [question], world.user)
        row = conn.execute("SELECT id FROM quiz_question").fetchone()
    assert row is not None
    body = {"question_id": row[0], "choice": 0 if correct else 1, "concept_id": world.concept}
    _send(world, "POST", "/quiz/answer", body)


def _study_quiz(world: World, correct: bool) -> None:
    point = _point(world)
    quiz = _send(world, "POST", "/v1/study/quizzes")
    pos = next(item["pos"] for item in quiz["items"] if item["point_id"] == point)
    url = f"/v1/study/quizzes/{quiz['id']}/items/{pos}/answer"
    result = _send(world, "POST", url, {"answer": "a" if correct else WRONG_WORDS})
    if not correct:
        _grade(world, result["ask_id"], "wrong")


def _daily_answer(world: World, correct: bool) -> None:
    # A Known concept gets a cold test, which takes its core point first: the detail point then
    # stays a review item.
    _point(world)
    point = _point(world, priority="detail", due=True)
    _get(world, "/v1/study/daily")
    url = f"/v1/study/daily/items/{point}/answer"
    result = _send(world, "POST", url, {"answer": "a" if correct else WRONG_WORDS})
    if not correct:
        _grade(world, result["ask_id"], "wrong")


def _explain_back(world: World, correct: bool) -> None:
    _point(world)
    body = {"concept_id": world.concept, "explanation": EXPLANATION}
    queued = _send(world, "POST", "/study/explain-back", body)
    with world.db.connect() as conn:
        job = get_job(conn, queued["job_id"], world.user)
        assert job is not None
        reply = "COVERED|1\n" if correct else "MISSED|1\n"
        lines = parse_reply(reply, LINE_FIELDS[EXPLAIN_BACK]).lines
        explain_back.apply_reply(conn, ask_from_job(job), lines)


def _imported_exam(world: World, correct: bool) -> None:
    payload = {
        "origin": "dojo",
        "taken_at": "2026-11-20T10:00:00+00:00",
        "passed": correct,
        "score": 0.5,
        "concepts": [{"concept": LABEL, "correct": correct}],
    }
    result = _send(world, "POST", "/exams/import", payload)
    confirmed = [world.concept] if correct else []
    _send(world, "POST", f"/exams/{result['id']}/confirm", {"concept_ids": confirmed})


def _exam_mode_proposal(world: World, correct: bool) -> None:
    """A wrong exam answer proposes Learning; this is the only proposal that records exam evidence."""
    session = _send(world, "POST", "/exam-mode/sessions", {"site_host": "exam.example"})["id"]
    with world.db.connect() as conn:
        insert_signal(conn, session, 1, "pending")
        mark_signal(
            conn,
            session,
            1,
            "analysed",
            world.topic,
            None,
            [world.concept],
            [],
            "likely_wrong",
            datetime.now(UTC),
        )
    _send(world, "POST", f"/exam-mode/sessions/{session}/end")
    url = f"/exam-mode/sessions/{session}/proposals/confirm"
    _send(world, "POST", url, {"key": f"concept:{world.concept}"})


def _course_progress(world: World, correct: bool) -> None:
    with world.db.connect() as conn:
        course = create_course(conn, world.user, "Cells", [world.concept])
        add_item_map(conn, world.user, course.id, {"i1": world.concept})
        set_status(conn, world.user, course.id, "ready")
    # One wrong item moves a Known score only to the Known line (0.9 - step 0.1 = 0.8), so a failure
    # sends two wrong items: the score drops to learning and the lower question opens.
    item = {"ok": int(correct), "bad": 0 if correct else 2, "stage": 0}
    url = f"/v1/courses/{course.id}/progress"
    _send(world, "PUT", url, {"items": {"i1": item}}, **{"If-Match": '"0"'})


def _project_check(world: World, correct: bool) -> None:
    payload = {
        "project": "kata",
        "check": "pytest -q",
        "concepts": [LABEL],
        "passed": correct,
        "exit_code": int(not correct),
        "duration_ms": 1200,
    }
    with world.db.connect() as conn:
        record_project_check(conn, world.user, payload, datetime.now(UTC))


def _cold_test(world: World, correct: bool) -> None:
    """A cold test exists only for a Known concept."""
    _seed_known(world)
    point = _point(world)
    _get(world, "/v1/study/daily")
    url = f"/v1/study/daily/items/{point}/answer"
    _send(world, "POST", url, {"answer": "a" if correct else WRONG_WORDS})


@dataclass(frozen=True)
class Writer:
    """One writer: how to drive it, the evidence its case leaves and what a failure shows.

    `succeeds` is the answer C1 gives: an exam-mode proposal records evidence only for a wrong one.
    `failed_answer` is None for a writer that cannot fail an answer.
    """

    run: Callable[[World, bool], None]
    kind: str
    outcome: str
    state: str
    failed_answer: str | None
    succeeds: bool = True


WRITERS = {
    "page_mark": Writer(_page_mark, "mark", "set", KNOWN, None),
    "source_quiz": Writer(_source_quiz, "source_quiz", "correct", LEARNING, "The wall"),
    "study_quiz": Writer(_study_quiz, "study_quiz", "correct", NEW, WRONG_WORDS),
    "daily_answer": Writer(_daily_answer, "study_quiz", "correct", NEW, WRONG_WORDS),
    "explain_back": Writer(_explain_back, "explain_back", "correct", LEARNING, EXPLANATION),
    "imported_exam": Writer(_imported_exam, "exam", "correct", KNOWN, "exam result"),
    "exam_mode_proposal": Writer(
        _exam_mode_proposal, "exam", "wrong", LEARNING, "exam mode at exam.example", False
    ),
    "course_progress": Writer(_course_progress, "course", "correct", NEW, "right 0, wrong 2"),
    "project_check": Writer(_project_check, "project", "correct", KNOWN, "exit code 1"),
    "cold_test": Writer(_cold_test, "cold_test", "correct", KNOWN, WRONG_WORDS),
}
FAILING = [name for name, writer in WRITERS.items() if writer.failed_answer is not None]


def _goal(world: World, track: int, name: str, concept: int) -> int:
    """A goal of `track` that holds `concept`; return its id."""
    goal = _send(world, "POST", f"/v1/tracks/{track}/goals", {"name": name, "deadline": None})
    source = {"kind": "text", "label": "notes", "body": "notes", "concept_ids": [concept]}
    _send(world, "POST", f"/v1/tracks/{track}/goals/{goal['id']}/sources", source)
    goal_id: int = goal["id"]
    return goal_id


def _track(world: World) -> int:
    body = {"name": "cells", "deadline": "2030-01-01", "items": []}
    track: int = _send(world, "POST", "/v1/tracks", body)["id"]
    return track


def _readers(
    world: World, concept: int, label: str, track: int, goal: int, canonical: int | None = None
) -> dict[str, str]:
    """The state each reader shows for `concept`; "new" where the reader holds nothing.

    GET /v1/study/known lists one row per canonical concept, so it is read at `canonical` when the
    concept is merged. The goal progress counts Known only: it reads "known" or "not known".
    """
    marks = {row["concept_id"]: row["state"] for row in _get(world, "/concepts/marks")}
    review = {row["concept_id"]: row["state"] for row in _get(world, "/v1/review/concepts")}
    lesson = _send(world, "POST", "/lesson-check", {"concept_ids": [concept]})["results"][0]
    call = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": "kata_concept_state", "arguments": {"concept": label}},
    }
    text = _send(world, "POST", "/mcp", call)["result"]["content"][0]["text"]
    # The egress gate quotes every data line with "> ".
    states = [line.split(": ", 1)[1] for line in text.splitlines() if line.startswith("> state: ")]
    goals = {view["id"]: view for view in _get(world, f"/v1/tracks/{track}/goals")}
    assert goals[goal]["total"] == 1
    known = {row["concept_id"]: row["state"] for row in _get(world, "/v1/study/known")}
    with world.db.connect() as conn:
        gaps, _, _ = gap_inputs(conn, world.user, world.cfg)
    return {
        "marks": marks.get(concept, NEW),
        "review": review[concept],
        "lesson_check": NEW if lesson["state"] == "abstain" else lesson["state"],
        "mcp": states[0] if states else NEW,
        "goal": KNOWN if goals[goal]["known"] == 1 else "not known",
        "study_known": known.get(concept if canonical is None else canonical, NEW),
        "gaps": gaps[str(concept)],
    }


def _all_show(state: str) -> dict[str, str]:
    names = ("marks", "review", "lesson_check", "mcp", "goal", "study_known", "gaps")
    shown = dict.fromkeys(names, state)
    shown["goal"] = KNOWN if state == KNOWN else "not known"
    return shown


def _record(world: World) -> dict[str, Any]:
    record: dict[str, Any] = _get(world, f"/v1/learning-record/concepts/{world.concept}")
    return record


def _rows_of_kind(record: dict[str, Any], kind: str) -> int:
    return sum(1 for row in record["evidence"] if row["kind"] == kind)


@pytest.mark.parametrize("name", list(WRITERS))
def test_writer_evidence_reaches_the_record_and_every_reader(world: World, name: str) -> None:
    writer = WRITERS[name]
    track = _track(world)
    goal = _goal(world, track, "goal", world.concept)
    # Some writers seed a known concept inside `run` with a row of another kind, so the count is per kind.
    before = _rows_of_kind(_record(world), writer.kind)

    writer.run(world, writer.succeeds)

    record = _record(world)
    assert _rows_of_kind(record, writer.kind) == before + 1
    assert (writer.kind, writer.outcome) in [
        (row["kind"], row["outcome"]) for row in record["evidence"]
    ]
    assert record["state"] == writer.state
    assert _readers(world, world.concept, LABEL, track, goal) == _all_show(writer.state)


@pytest.mark.parametrize("name", FAILING)
def test_failure_keeps_known_until_the_lower_answer(world: World, name: str) -> None:
    writer = WRITERS[name]
    assert writer.failed_answer is not None
    track = _track(world)
    goal = _goal(world, track, "goal", world.concept)
    _seed_known(world)

    writer.run(world, False)

    assert _readers(world, world.concept, LABEL, track, goal) == _all_show(KNOWN)
    questions = _get(world, "/v1/learning-record/questions")
    assert [(q["concept_id"], q["kind"]) for q in questions] == [(world.concept, writer.kind)]
    shown = json.dumps([questions[0]["answer"], questions[0]["detail"]])
    assert writer.failed_answer in shown

    url = f"/v1/learning-record/questions/{questions[0]['id']}/answer"
    _send(world, "POST", url, {"lower": True})

    assert _readers(world, world.concept, LABEL, track, goal) == _all_show(LEARNING)


def test_merged_concepts_show_one_state_and_their_own_after_undo(world: World) -> None:
    kept, merged = world.concept, _concept(world.db, world.topic, "Chondriosome")
    track = _track(world)
    kept_goal = _goal(world, track, "kept", kept)
    merged_goal = _goal(world, track, "merged", merged)
    _send(world, "PUT", f"/concepts/{kept}/mark", {"state": LEARNING})
    _send(world, "PUT", f"/concepts/{merged}/mark", {"state": KNOWN})

    with world.db.connect() as conn:
        merge_id = record_merge(conn, world.user, kept, merged, 0.9)

    assert _readers(world, kept, LABEL, track, kept_goal) == _all_show(LEARNING)
    assert _readers(world, merged, "Chondriosome", track, merged_goal, kept) == _all_show(LEARNING)

    _send(world, "POST", f"/v1/graph/merges/{merge_id}/undo")

    assert _readers(world, kept, LABEL, track, kept_goal) == _all_show(LEARNING)
    assert _readers(world, merged, "Chondriosome", track, merged_goal) == _all_show(KNOWN)
