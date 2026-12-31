"""Every mark reader shows the one learning record: study evidence alone, and a merged concept."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.planning.goals_store import goal_marks
from kata_core.storage.concept_merges import record_merge
from kata_core.storage.concepts import (
    create_concept,
    get_concept_mark_detail,
    list_concept_marks_detail,
    list_visible_concepts,
    set_concept_mark,
)
from kata_core.storage.learning_record import Evidence, record_evidence
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.scratch_db import ScratchDatabase


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _topic(conn: psycopg.Connection[Any], label: str) -> int:
    category = ensure_category(conn, "mark-readers")
    return ensure_topic(conn, category, label)


def _insert_id(conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...]) -> int:
    """Run an INSERT ... RETURNING id and return the id."""
    row = conn.execute(sql, params).fetchone()
    assert row is not None
    return int(row[0])


def _course_evidence(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> None:
    """Raise the state of `concept_id` to known by course evidence alone, with no user mark."""
    record_evidence(
        conn,
        user_id,
        concept_id,
        Evidence(kind="course", outcome="correct", state="known", basis="course"),
    )


def test_marks_list_shows_state_raised_by_evidence_alone(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = create_concept(conn, _topic(conn, "closures"), "free variables")
    _course_evidence(conn, alice, concept)
    rows = list_concept_marks_detail(conn, alice)
    assert [(row[0], row[2]) for row in rows] == [(concept, "known")]


def test_review_tree_reader_shows_state_raised_by_evidence_alone(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = create_concept(conn, _topic(conn, "closures"), "free variables")
    _course_evidence(conn, alice, concept)
    visible = list_visible_concepts(conn, alice)
    assert [(item.concept_id, item.state) for item in visible] == [(concept, "known")]


def test_goal_progress_shows_state_raised_by_evidence_alone(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = create_concept(conn, _topic(conn, "closures"), "free variables")
    _course_evidence(conn, alice, concept)
    track_id = _insert_id(
        conn,
        "INSERT INTO track (user_id, name, deadline, priority) "
        "VALUES (%s, 'closures', '2030-01-01', 1) RETURNING id",
        (alice,),
    )
    goal_id = _insert_id(
        conn,
        "INSERT INTO track_goal (track_id, name) VALUES (%s, 'closures goal') RETURNING id",
        (track_id,),
    )
    conn.execute(
        "INSERT INTO track_goal_concept (goal_id, concept_id) VALUES (%s, %s)", (goal_id, concept)
    )
    assert [(cid, state) for cid, state, _at in goal_marks(conn, alice, goal_id)] == [
        (concept, "known")
    ]


def test_mark_on_merged_concept_is_stored_on_canonical_and_shows_on_both(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    record_merge(conn, alice, canonical, merged, 0.9)
    set_concept_mark(conn, alice, merged, "learning", "read the RFC")
    stored = conn.execute(
        "SELECT concept_id, state FROM study_known WHERE user_id = %s", (alice,)
    ).fetchall()
    assert [(int(cid), str(state)) for cid, state in stored] == [(canonical, "learning")]
    on_canonical = get_concept_mark_detail(conn, alice, canonical)
    on_merged = get_concept_mark_detail(conn, alice, merged)
    assert on_canonical is not None and on_canonical[2] == "learning"
    assert on_merged is not None and on_merged[2] == "learning"
