"""Automatic concept merge on scan extract output: threshold, untrusted `same_as`, undone pairs, ignored concepts (D53)."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.scan.auto_merge import maybe_merge
from kata_core.storage.concept_merges import canonical_of, record_merge, undo_merge
from kata_core.storage.concepts import create_concept, ignore_concept
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.scratch_db import ScratchDatabase

THRESHOLD = 0.95
TARGET_LABEL = "Mitosis"
MERGED_LABEL = "Cell division"


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


@pytest.fixture
def pair(conn: psycopg.Connection[Any]) -> tuple[int, int, int, int]:
    """Return (user_id, target_id, merged_id, topic_id): a shared target and a private concept of one user."""
    row = conn.execute(
        "INSERT INTO users (name) VALUES (%s) RETURNING id", ("auto-merge",)
    ).fetchone()
    assert row is not None
    user_id = int(row[0])
    topic_id = ensure_topic(
        conn, ensure_category(conn, "auto-merge-tests"), "Cells", owner_user_id=None
    )
    target_id = create_concept(conn, topic_id, TARGET_LABEL)
    merged_id = create_concept(conn, topic_id, MERGED_LABEL, owner_user_id=user_id)
    return user_id, target_id, merged_id, topic_id


def _same_as(confidence: object, name: object = TARGET_LABEL) -> dict[str, object]:
    return {"name": name, "confidence": confidence}


def test_below_threshold_merges_nothing(
    conn: psycopg.Connection[Any], pair: tuple[int, int, int, int]
) -> None:
    user_id, _target_id, merged_id, topic_id = pair
    merge_id = maybe_merge(conn, user_id, topic_id, merged_id, _same_as(0.94), THRESHOLD)
    assert merge_id is None
    assert canonical_of(conn, user_id, merged_id) == merged_id


def test_at_threshold_merges_into_target(
    conn: psycopg.Connection[Any], pair: tuple[int, int, int, int]
) -> None:
    user_id, target_id, merged_id, topic_id = pair
    merge_id = maybe_merge(conn, user_id, topic_id, merged_id, _same_as(0.95), THRESHOLD)
    assert merge_id is not None
    assert canonical_of(conn, user_id, merged_id) == target_id


@pytest.mark.parametrize(
    "same_as",
    [
        pytest.param(None, id="null"),
        pytest.param("Mitosis", id="text"),
        pytest.param(["Mitosis", 0.99], id="list"),
        pytest.param({"confidence": 0.99}, id="no-name"),
        pytest.param(_same_as(0.99, name=""), id="empty-name"),
        pytest.param(_same_as(0.99, name="x" * 201), id="name-over-200"),
        pytest.param(_same_as(0.99, name=7), id="name-not-text"),
        pytest.param(_same_as(True), id="confidence-boolean"),
        pytest.param(_same_as("0.99"), id="confidence-text"),
        pytest.param(_same_as(float("nan")), id="confidence-nan"),
        pytest.param(_same_as(1.5), id="confidence-above-one"),
        pytest.param(_same_as(-0.1), id="confidence-below-zero"),
    ],
)
def test_garbage_same_as_merges_nothing(
    conn: psycopg.Connection[Any],
    pair: tuple[int, int, int, int],
    same_as: object,
) -> None:
    user_id, _target_id, merged_id, topic_id = pair
    assert maybe_merge(conn, user_id, topic_id, merged_id, same_as, THRESHOLD) is None
    assert canonical_of(conn, user_id, merged_id) == merged_id


def test_same_name_as_the_concept_itself_merges_nothing(
    conn: psycopg.Connection[Any], pair: tuple[int, int, int, int]
) -> None:
    user_id, _target_id, merged_id, topic_id = pair
    assert (
        maybe_merge(conn, user_id, topic_id, merged_id, _same_as(1.0, MERGED_LABEL), THRESHOLD)
        is None
    )
    assert canonical_of(conn, user_id, merged_id) == merged_id


def test_undone_pair_is_not_merged_again(
    conn: psycopg.Connection[Any], pair: tuple[int, int, int, int]
) -> None:
    user_id, target_id, merged_id, topic_id = pair
    merge_id = record_merge(conn, user_id, target_id, merged_id, 0.99)
    undo_merge(conn, user_id, merge_id)
    assert maybe_merge(conn, user_id, topic_id, merged_id, _same_as(0.99), THRESHOLD) is None
    assert canonical_of(conn, user_id, merged_id) == merged_id


def test_ignored_concept_is_not_merged(
    conn: psycopg.Connection[Any], pair: tuple[int, int, int, int]
) -> None:
    user_id, _target_id, merged_id, topic_id = pair
    ignore_concept(conn, user_id, merged_id)
    assert maybe_merge(conn, user_id, topic_id, merged_id, _same_as(0.99), THRESHOLD) is None
    assert canonical_of(conn, user_id, merged_id) == merged_id
