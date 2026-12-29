"""Graph reads (T11): visibility per user, merged_into follow, page and topic views, unknown ids.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.graph.concepts import upsert_edge, upsert_source
from kata_core.graph.contexts import upsert_mention
from kata_core.graph.identity import merge, undo_merge
from kata_core.graph.points import upsert_point
from kata_core.graph.reads import concept_detail, page_view, topic_tree
from kata_core.storage.users import create_user
from support.concepts import seed_concept
from support.scratch_db import ScratchDatabase

MODEL = "m1"
PROMPT = "p1"
PAGE = "page-1"


@pytest.fixture
def alice(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        return create_user(conn, "alice")


@pytest.fixture
def bob(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        return create_user(conn, "bob")


def _point_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "question": "What is mitosis?",
        "answer": "Cell division into two nuclei.",
        "level": "core",
        "type": "recall",
        "claim_source": None,
        "scope": "private",
    }
    row.update(overrides)
    # A point with the same quote on one concept is the same point: each test row gets its own quote.
    row.setdefault("quote", f"Quote of {row['question']}")
    return row


def _concept(conn: psycopg.Connection[Any], user_id: int, name: str = "Mitosis") -> int:
    return seed_concept(conn, name, user_id, topic_path=["Biology"])


def _questions(detail: dict[str, Any] | None) -> list[str]:
    assert detail is not None
    return [point["question"] for point in detail["points"]]


def test_each_user_sees_own_private_and_public_points_never_the_other_private(
    db: ScratchDatabase, alice: int, bob: int
) -> None:
    with db.connect() as conn:
        concept = _concept(conn, alice)
        alice_source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        bob_source = upsert_source(conn, bob, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            alice,
            concept,
            _point_row(question="Public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            alice,
            concept,
            _point_row(question="Alice private Q"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            bob,
            concept,
            _point_row(question="Bob private Q"),
            bob_source,
            MODEL,
            PROMPT,
        )
        alice_view = concept_detail(conn, alice, concept)
        bob_view = concept_detail(conn, bob, concept)
    assert sorted(_questions(alice_view)) == ["Alice private Q", "Public Q"]
    assert sorted(_questions(bob_view)) == ["Bob private Q", "Public Q"]


def test_merged_concept_id_returns_canonical_detail_and_undo_returns_itself(
    db: ScratchDatabase, alice: int
) -> None:
    with db.connect() as conn:
        canonical = _concept(conn, alice, "Cell division")
        loser = _concept(conn, alice, "Mitosis")
        merge_id = merge(conn, "concept", canonical, loser, alice)
        merged_detail = concept_detail(conn, alice, loser)
        undo_merge(conn, "concept", merge_id, alice)
        undone_detail = concept_detail(conn, alice, loser)
    assert merged_detail is not None
    assert merged_detail["id"] == canonical
    assert merged_detail["name"] == "Cell division"
    assert undone_detail is not None
    assert undone_detail["id"] == loser
    assert undone_detail["name"] == "Mitosis"


def test_points_sort_core_before_detail(db: ScratchDatabase, alice: int) -> None:
    with db.connect() as conn:
        concept = _concept(conn, alice)
        source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            alice,
            concept,
            _point_row(question="Detail Q", level="detail"),
            source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            alice,
            concept,
            _point_row(question="Core Q", level="core"),
            source,
            MODEL,
            PROMPT,
        )
        detail = concept_detail(conn, alice, concept)
    assert _questions(detail) == ["Core Q", "Detail Q"]


def test_claim_source_passes_through_and_plain_point_has_none(
    db: ScratchDatabase, alice: int
) -> None:
    with db.connect() as conn:
        concept = _concept(conn, alice)
        source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            alice,
            concept,
            _point_row(question="Claim Q", claim_source="Ada"),
            source,
            MODEL,
            PROMPT,
        )
        upsert_point(conn, alice, concept, _point_row(question="Plain Q"), source, MODEL, PROMPT)
        detail = concept_detail(conn, alice, concept)
    assert detail is not None
    by_question = {point["question"]: point for point in detail["points"]}
    assert by_question["Claim Q"]["claim_source"] == "Ada"
    assert by_question["Plain Q"]["claim_source"] is None


def test_page_view_lists_only_rows_of_this_page_and_its_mentions(
    db: ScratchDatabase, alice: int
) -> None:
    with db.connect() as conn:
        concept = _concept(conn, alice)
        page_source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        other_source = upsert_source(conn, alice, "page-2", "https://example.test/b", "B")
        upsert_point(
            conn,
            alice,
            concept,
            _point_row(question="On page one"),
            page_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            alice,
            concept,
            _point_row(question="On page two"),
            other_source,
            MODEL,
            PROMPT,
        )
        upsert_mention(conn, page_source, "Ada Lovelace")
        view = page_view(conn, alice, PAGE)
    assert [point["question"] for point in view["points"]] == ["On page one"]
    assert [mention["name"] for mention in view["mentions"]] == ["Ada Lovelace"]
    assert view["mentions"][0]["concept_id"] is None
    assert [concept_row["id"] for concept_row in view["concepts"]] == [concept]


def test_topic_tree_nests_topics_and_lists_concepts_with_visible_points(
    db: ScratchDatabase, alice: int, bob: int
) -> None:
    with db.connect() as conn:
        mitosis = seed_concept(conn, "Mitosis", alice, topic_path=["Biology", "Cells"])
        bobs_only = seed_concept(conn, "Titration", bob, topic_path=["Chemistry"])
        alice_source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        bob_source = upsert_source(conn, bob, PAGE, "https://example.test/a", "A")
        upsert_point(conn, alice, mitosis, _point_row(), alice_source, MODEL, PROMPT)
        upsert_point(conn, bob, bobs_only, _point_row(), bob_source, MODEL, PROMPT)
        tree = topic_tree(conn, alice)
    assert [root["name"] for root in tree] == ["Biology", "Chemistry"]
    biology = tree[0]
    assert biology["concepts"] == []
    assert [child["name"] for child in biology["children"]] == ["Cells"]
    assert [item["name"] for item in biology["children"][0]["concepts"]] == ["Mitosis"]
    assert tree[1]["concepts"] == []


def test_unknown_concept_id_returns_none(db: ScratchDatabase, alice: int) -> None:
    with db.connect() as conn:
        assert concept_detail(conn, alice, 999_999) is None


def test_page_view_hides_concept_that_only_another_users_private_point_uses(
    db: ScratchDatabase, alice: int, bob: int
) -> None:
    with db.connect() as conn:
        concept = _concept(conn, alice)
        alice_source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            alice,
            concept,
            _point_row(question="Alice private Q"),
            alice_source,
            MODEL,
            PROMPT,
        )
        alice_view = page_view(conn, alice, PAGE)
        bob_view = page_view(conn, bob, PAGE)
    assert [row["id"] for row in alice_view["concepts"]] == [concept]
    assert bob_view["concepts"] == []
    assert bob_view["points"] == []


def test_concept_detail_hides_concept_that_only_another_users_private_point_uses(
    db: ScratchDatabase, alice: int, bob: int
) -> None:
    with db.connect() as conn:
        concept = _concept(conn, alice)
        alice_source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            alice,
            concept,
            _point_row(question="Alice private Q"),
            alice_source,
            MODEL,
            PROMPT,
        )
        alice_view = concept_detail(conn, alice, concept)
        bob_view = concept_detail(conn, bob, concept)
    assert _questions(alice_view) == ["Alice private Q"]
    assert bob_view is None


def test_concept_detail_drops_edge_to_concept_only_another_users_private_point_uses(
    db: ScratchDatabase, alice: int, bob: int
) -> None:
    with db.connect() as conn:
        mitosis = _concept(conn, alice)
        meiosis = _concept(conn, alice, "Meiosis")
        alice_source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        bob_source = upsert_source(conn, bob, PAGE, "https://example.test/b", "B")
        upsert_point(
            conn,
            bob,
            mitosis,
            _point_row(question="Bob public Q", scope="public"),
            bob_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            alice,
            meiosis,
            _point_row(question="Alice private Q"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_edge(conn, mitosis, meiosis, "related", alice_source)
        bob_view = concept_detail(conn, bob, mitosis)
    assert _questions(bob_view) == ["Bob public Q"]
    assert bob_view is not None
    assert bob_view["edges"] == []


def test_concept_detail_keeps_edge_to_concept_the_reader_sees(
    db: ScratchDatabase, alice: int, bob: int
) -> None:
    with db.connect() as conn:
        mitosis = _concept(conn, alice)
        meiosis = _concept(conn, alice, "Meiosis")
        alice_source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            alice,
            mitosis,
            _point_row(question="Public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            alice,
            meiosis,
            _point_row(question="Meiosis public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_edge(conn, mitosis, meiosis, "related", alice_source)
        bob_view = concept_detail(conn, bob, mitosis)
    assert bob_view is not None
    assert bob_view["edges"] == [
        {"direction": "out", "kind": "related", "concept_id": meiosis, "name": "Meiosis"}
    ]


def test_concept_detail_hides_edge_to_concept_with_no_points_or_contexts(
    db: ScratchDatabase, alice: int, bob: int
) -> None:
    with db.connect() as conn:
        mitosis = _concept(conn, alice)
        bare = _concept(conn, alice, "Bare")
        alice_source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            alice,
            mitosis,
            _point_row(question="Public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_edge(conn, bare, mitosis, "related", alice_source)
        bob_view = concept_detail(conn, bob, mitosis)
    assert bob_view is not None
    assert bob_view["edges"] == []


def test_concept_detail_hides_edge_to_concept_whose_only_point_is_private_and_merged(
    db: ScratchDatabase, alice: int, bob: int
) -> None:
    with db.connect() as conn:
        mitosis = _concept(conn, alice)
        hidden = _concept(conn, alice, "Hidden")
        alice_source = upsert_source(conn, alice, PAGE, "https://example.test/a", "A")
        public_point = upsert_point(
            conn,
            alice,
            mitosis,
            _point_row(question="Public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        private_point = upsert_point(
            conn,
            alice,
            hidden,
            _point_row(question="Private Q", scope="private"),
            alice_source,
            MODEL,
            PROMPT,
        )
        merge(conn, "point", public_point, private_point, alice)
        upsert_edge(conn, hidden, mitosis, "related", alice_source)
        bob_view = concept_detail(conn, bob, mitosis)
    assert bob_view is not None
    assert bob_view["edges"] == []
