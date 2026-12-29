"""Page view lists the kg concepts a user remembers on the page (task-6): one test per Done item.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
from kata_core.graph.concepts import upsert_source
from kata_core.graph.identity import ensure_concept, ensure_topic_path
from kata_core.graph.points import upsert_point
from kata_core.graph.reads import page_view
from kata_core.storage.concepts import create_concept, ignore_concept, set_concept_definition
from kata_core.storage.scan_blocks import remember_block_concepts
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.storage.users import create_user
from support.scratch_db import ScratchDatabase

MODEL = "m1"
PROMPT = "p1"
PAGE = "page-1"
BLOCK = "block-1"


def _study_concept(conn: psycopg.Connection[Any], label: str, owner: int | None) -> int:
    category = ensure_category(conn, "remembered-tests")
    topic = ensure_topic(conn, category, "Biology", owner_user_id=None)
    return create_concept(conn, topic, label, owner)


def _kg_concept(conn: psycopg.Connection[Any], name: str) -> int:
    topic = ensure_topic_path(conn, ["Biology"])
    return ensure_concept(conn, name, topic, MODEL, PROMPT)


def _concept_names(view: dict[str, Any]) -> list[str]:
    return [concept["name"] for concept in view["concepts"]]


def test_remembered_concept_with_definition_and_no_point_gets_a_row_listed_once(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        # Arrange: a study concept with a definition, remembered on the page, and its kg concept.
        alice = create_user(conn, "alice")
        study = _study_concept(conn, "Mitosis", alice)
        set_concept_definition(conn, alice, study, "Cell division into two nuclei.")
        remember_block_concepts(conn, alice, PAGE, BLOCK, [study])
        kg = _kg_concept(conn, "Mitosis")
        # A second remembered block with the same concept must not repeat the row.
        remember_block_concepts(conn, alice, PAGE, "block-2", [study])

        # Act
        view = page_view(conn, alice, PAGE)

        # Assert: one row, with the kg concept, and no point on the page.
        assert [concept["id"] for concept in view["concepts"]] == [kg]
        assert view["points"] == []


def test_remembered_concept_already_on_page_by_a_point_is_listed_once(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        study = _study_concept(conn, "Mitosis", alice)
        remember_block_concepts(conn, alice, PAGE, BLOCK, [study])
        kg = _kg_concept(conn, "Mitosis")
        source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            alice,
            kg,
            {
                "question": "What is mitosis?",
                "answer": "Cell division.",
                "level": "core",
                "type": "recall",
                "claim_source": None,
                "scope": "public",
                "quote": "Mitosis quote",
            },
            source,
            MODEL,
            PROMPT,
        )

        view = page_view(conn, alice, PAGE)

        assert [concept["id"] for concept in view["concepts"]] == [kg]


def test_ignored_remembered_concept_is_not_listed(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        study = _study_concept(conn, "Mitosis", alice)
        remember_block_concepts(conn, alice, PAGE, BLOCK, [study])
        _kg_concept(conn, "Mitosis")
        ignore_concept(conn, alice, study)

        view = page_view(conn, alice, PAGE)

        assert _concept_names(view) == []


def test_another_users_memory_of_the_page_adds_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        bob = create_user(conn, "bob")
        study = _study_concept(conn, "Mitosis", owner=None)
        remember_block_concepts(conn, bob, PAGE, BLOCK, [study])
        _kg_concept(conn, "Mitosis")

        view = page_view(conn, alice, PAGE)

        assert _concept_names(view) == []


def test_remembered_concept_without_kg_concept_is_skipped_and_creates_no_row(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "alice")
        study = _study_concept(conn, "Osmosis", alice)
        remember_block_concepts(conn, alice, PAGE, BLOCK, [study])
        kg_rows_before = conn.execute("SELECT count(*) FROM kg_concepts").fetchone()

        view = page_view(conn, alice, PAGE)

        assert _concept_names(view) == []
        assert conn.execute("SELECT count(*) FROM kg_concepts").fetchone() == kg_rows_before
