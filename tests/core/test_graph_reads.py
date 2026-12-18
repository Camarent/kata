"""Graph reads (T11): visibility per user, merged_into follow, page and topic views, unknown ids.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
from kata_core.graph.concepts import upsert_concept, upsert_edge, upsert_source, upsert_topic_path
from kata_core.graph.contexts import upsert_mention
from kata_core.graph.merges import merge, undo_merge
from kata_core.graph.points import upsert_point
from kata_core.graph.reads import concept_detail, page_view, topic_tree
from support.scratch_db import ScratchDatabase

ALICE = 7
BOB = 8
MODEL = "m1"
PROMPT = "p1"
PAGE = "page-1"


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


def _topic_and_concept(conn: psycopg.Connection[Any], name: str = "Mitosis") -> tuple[int, int]:
    topic = upsert_topic_path(conn, ["Biology"])
    concept = upsert_concept(conn, name, [], topic, MODEL, PROMPT)
    return topic, concept


def _questions(detail: dict[str, Any] | None) -> list[str]:
    assert detail is not None
    return [point["question"] for point in detail["points"]]


def test_each_user_sees_own_private_and_public_points_never_the_other_private(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        _, concept = _topic_and_concept(conn)
        alice_source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        bob_source = upsert_source(conn, BOB, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            ALICE,
            concept,
            _point_row(question="Public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            ALICE,
            concept,
            _point_row(question="Alice private Q"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            BOB,
            concept,
            _point_row(question="Bob private Q"),
            bob_source,
            MODEL,
            PROMPT,
        )
        alice_view = concept_detail(conn, ALICE, concept)
        bob_view = concept_detail(conn, BOB, concept)
    assert sorted(_questions(alice_view)) == ["Alice private Q", "Public Q"]
    assert sorted(_questions(bob_view)) == ["Bob private Q", "Public Q"]


def test_merged_concept_id_returns_canonical_detail_and_undo_returns_itself(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        topic, canonical = _topic_and_concept(conn, "Cell division")
        loser = upsert_concept(conn, "Mitosis", [], topic, MODEL, PROMPT)
        merge_id = merge(conn, "concept", canonical, loser, ALICE)
        merged_detail = concept_detail(conn, ALICE, loser)
        undo_merge(conn, "concept", merge_id, ALICE)
        undone_detail = concept_detail(conn, ALICE, loser)
    assert merged_detail is not None
    assert merged_detail["id"] == canonical
    assert merged_detail["name"] == "Cell division"
    assert undone_detail is not None
    assert undone_detail["id"] == loser
    assert undone_detail["name"] == "Mitosis"


def test_points_sort_core_before_detail(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, concept = _topic_and_concept(conn)
        source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            ALICE,
            concept,
            _point_row(question="Detail Q", level="detail"),
            source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            ALICE,
            concept,
            _point_row(question="Core Q", level="core"),
            source,
            MODEL,
            PROMPT,
        )
        detail = concept_detail(conn, ALICE, concept)
    assert _questions(detail) == ["Core Q", "Detail Q"]


def test_claim_source_passes_through_and_plain_point_has_none(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, concept = _topic_and_concept(conn)
        source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            ALICE,
            concept,
            _point_row(question="Claim Q", claim_source="Ada"),
            source,
            MODEL,
            PROMPT,
        )
        upsert_point(conn, ALICE, concept, _point_row(question="Plain Q"), source, MODEL, PROMPT)
        detail = concept_detail(conn, ALICE, concept)
    assert detail is not None
    by_question = {point["question"]: point for point in detail["points"]}
    assert by_question["Claim Q"]["claim_source"] == "Ada"
    assert by_question["Plain Q"]["claim_source"] is None


def test_page_view_lists_only_rows_of_this_page_and_its_mentions(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, concept = _topic_and_concept(conn)
        page_source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        other_source = upsert_source(conn, ALICE, "page-2", "https://example.test/b", "B")
        upsert_point(
            conn,
            ALICE,
            concept,
            _point_row(question="On page one"),
            page_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            ALICE,
            concept,
            _point_row(question="On page two"),
            other_source,
            MODEL,
            PROMPT,
        )
        upsert_mention(conn, page_source, "Ada Lovelace")
        view = page_view(conn, ALICE, PAGE)
    assert [point["question"] for point in view["points"]] == ["On page one"]
    assert [mention["name"] for mention in view["mentions"]] == ["Ada Lovelace"]
    assert view["mentions"][0]["concept_id"] is None
    assert [concept_row["id"] for concept_row in view["concepts"]] == [concept]


def test_topic_tree_nests_topics_and_lists_concepts_with_visible_points(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        leaf = upsert_topic_path(conn, ["Biology", "Cells"])
        mitosis = upsert_concept(conn, "Mitosis", [], leaf, MODEL, PROMPT)
        chemistry = upsert_topic_path(conn, ["Chemistry"])
        bobs_only = upsert_concept(conn, "Titration", [], chemistry, MODEL, PROMPT)
        alice_source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        bob_source = upsert_source(conn, BOB, PAGE, "https://example.test/a", "A")
        upsert_point(conn, ALICE, mitosis, _point_row(), alice_source, MODEL, PROMPT)
        upsert_point(conn, BOB, bobs_only, _point_row(), bob_source, MODEL, PROMPT)
        tree = topic_tree(conn, ALICE)
    assert [root["name"] for root in tree] == ["Biology", "Chemistry"]
    biology = tree[0]
    assert biology["concepts"] == []
    assert [child["name"] for child in biology["children"]] == ["Cells"]
    assert [item["name"] for item in biology["children"][0]["concepts"]] == ["Mitosis"]
    assert tree[1]["concepts"] == []


def test_unknown_concept_id_returns_none(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert concept_detail(conn, ALICE, 999_999) is None


def test_page_view_hides_concept_that_only_another_users_private_point_uses(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        _, concept = _topic_and_concept(conn)
        alice_source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            ALICE,
            concept,
            _point_row(question="Alice private Q"),
            alice_source,
            MODEL,
            PROMPT,
        )
        alice_view = page_view(conn, ALICE, PAGE)
        bob_view = page_view(conn, BOB, PAGE)
    assert [row["id"] for row in alice_view["concepts"]] == [concept]
    assert bob_view["concepts"] == []
    assert bob_view["points"] == []


def test_concept_detail_hides_concept_that_only_another_users_private_point_uses(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        _, concept = _topic_and_concept(conn)
        alice_source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            ALICE,
            concept,
            _point_row(question="Alice private Q"),
            alice_source,
            MODEL,
            PROMPT,
        )
        alice_view = concept_detail(conn, ALICE, concept)
        bob_view = concept_detail(conn, BOB, concept)
    assert _questions(alice_view) == ["Alice private Q"]
    assert bob_view is None


def test_concept_detail_drops_edge_to_concept_only_another_users_private_point_uses(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        topic, mitosis = _topic_and_concept(conn)
        meiosis = upsert_concept(conn, "Meiosis", [], topic, MODEL, PROMPT)
        alice_source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        bob_source = upsert_source(conn, BOB, PAGE, "https://example.test/b", "B")
        upsert_point(
            conn,
            BOB,
            mitosis,
            _point_row(question="Bob public Q", scope="public"),
            bob_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            ALICE,
            meiosis,
            _point_row(question="Alice private Q"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_edge(conn, mitosis, meiosis, "related", alice_source)
        bob_view = concept_detail(conn, BOB, mitosis)
    assert _questions(bob_view) == ["Bob public Q"]
    assert bob_view is not None
    assert bob_view["edges"] == []


def test_concept_detail_keeps_edge_to_concept_the_reader_sees(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic, mitosis = _topic_and_concept(conn)
        meiosis = upsert_concept(conn, "Meiosis", [], topic, MODEL, PROMPT)
        alice_source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            ALICE,
            mitosis,
            _point_row(question="Public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            ALICE,
            meiosis,
            _point_row(question="Meiosis public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_edge(conn, mitosis, meiosis, "related", alice_source)
        bob_view = concept_detail(conn, BOB, mitosis)
    assert bob_view is not None
    assert bob_view["edges"] == [
        {"direction": "out", "kind": "related", "concept_id": meiosis, "name": "Meiosis"}
    ]


def test_concept_detail_keeps_edge_to_concept_with_no_points_or_contexts(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        topic, mitosis = _topic_and_concept(conn)
        bare = upsert_concept(conn, "Bare", [], topic, MODEL, PROMPT)
        alice_source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        upsert_point(
            conn,
            ALICE,
            mitosis,
            _point_row(question="Public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        upsert_edge(conn, bare, mitosis, "related", alice_source)
        bob_view = concept_detail(conn, BOB, mitosis)
    assert bob_view is not None
    assert bob_view["edges"] == [
        {"direction": "in", "kind": "related", "concept_id": bare, "name": "Bare"}
    ]


def test_concept_detail_hides_edge_to_concept_whose_only_point_is_private_and_merged(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        topic, mitosis = _topic_and_concept(conn)
        hidden = upsert_concept(conn, "Hidden", [], topic, MODEL, PROMPT)
        alice_source = upsert_source(conn, ALICE, PAGE, "https://example.test/a", "A")
        public_point = upsert_point(
            conn,
            ALICE,
            mitosis,
            _point_row(question="Public Q", scope="public"),
            alice_source,
            MODEL,
            PROMPT,
        )
        private_point = upsert_point(
            conn,
            ALICE,
            hidden,
            _point_row(question="Private Q", scope="private"),
            alice_source,
            MODEL,
            PROMPT,
        )
        merge(conn, "point", public_point, private_point, ALICE)
        upsert_edge(conn, hidden, mitosis, "related", alice_source)
        bob_view = concept_detail(conn, BOB, mitosis)
    assert bob_view is not None
    assert bob_view["edges"] == []
