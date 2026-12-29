"""Graph points, contexts and mentions (T3): scope, claims, trust, rescans, topic and mention targets.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.graph.concepts import upsert_source
from kata_core.graph.identity import ensure_topic_path
from kata_core.graph.contexts import upsert_context, upsert_mention
from kata_core.graph.points import set_row_trust, upsert_point
from kata_core.storage.users import create_user
from support.concepts import mark_merged, seed_concept
from support.scratch_db import ScratchDatabase

MODEL = "m1"
PROMPT = "p1"


@pytest.fixture
def user_id(db: ScratchDatabase) -> int:
    """The scanning user: the one whose private and public points the tests write."""
    with db.connect() as conn:
        return create_user(conn, "scanner")


@pytest.fixture
def other_id(db: ScratchDatabase) -> int:
    """A second user, for the two-users trust test."""
    with db.connect() as conn:
        return create_user(conn, "other")


def _point_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "question": "What is mitosis?",
        "answer": "Cell division into two nuclei.",
        "quote": "Mitosis divides the nucleus.",
        "level": "core",
        "type": "recall",
        "claim_source": None,
        "scope": "private",
    }
    row.update(overrides)
    return row


def _count(conn: psycopg.Connection[Any], table: str) -> int:
    row = conn.execute(f"SELECT count(*) FROM {table}").fetchone()
    assert row is not None
    return int(row[0])


def _concept_and_source(
    conn: psycopg.Connection[Any], user_id: int, page_key: str = "page-1"
) -> tuple[int, int, int]:
    topic = ensure_topic_path(conn, ["Biology"])
    concept = seed_concept(conn, "Mitosis", user_id, topic_path=["Biology"])
    source = upsert_source(conn, user_id, page_key, "https://example.test/a", "A")
    return topic, concept, source


@pytest.mark.parametrize(
    ("overrides", "owned"),
    [
        pytest.param({"scope": "public"}, False, id="public-is-shared"),
        pytest.param({"scope": "private"}, True, id="private-is-owned"),
        pytest.param({"scope": "secret"}, True, id="unknown-is-owned"),
        pytest.param({"scope": None}, True, id="missing-is-owned"),
    ],
)
def test_scope_sets_owner_public_null_otherwise_scanning_user(
    db: ScratchDatabase, user_id: int, overrides: dict[str, Any], owned: bool
) -> None:
    row = _point_row(**overrides)
    if overrides["scope"] is None:
        del row["scope"]
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn, user_id)
        point = upsert_point(conn, user_id, concept, row, source, MODEL, PROMPT)
        owner = conn.execute(
            "SELECT owner_user_id FROM kg_points WHERE id = %s", (point,)
        ).fetchone()
    assert owner == ((user_id if owned else None),)


def test_claim_source_is_kept_and_plain_point_has_null(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn, user_id)
        claim = upsert_point(
            conn,
            user_id,
            concept,
            _point_row(question="Q1", claim_source="Ada"),
            source,
            MODEL,
            PROMPT,
        )
        plain = upsert_point(
            conn, user_id, concept, _point_row(question="Q2"), source, MODEL, PROMPT
        )
        stored = dict(
            conn.execute(
                "SELECT id, claim_source FROM kg_points WHERE id IN (%s, %s)", (claim, plain)
            ).fetchall()
        )
    assert stored == {claim: "Ada", plain: None}


def test_two_sources_of_one_user_make_point_solid_but_concept_provisional(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        _, concept, first_source = _concept_and_source(conn, user_id, "page-1")
        second_source = upsert_source(conn, user_id, "page-2", "https://example.test/b", "B")
        point = upsert_point(
            conn, user_id, concept, _point_row(scope="public"), first_source, MODEL, PROMPT
        )
        upsert_point(
            conn, user_id, concept, _point_row(scope="public"), second_source, MODEL, PROMPT
        )
        point_trust = conn.execute("SELECT trust FROM kg_points WHERE id = %s", (point,)).fetchone()
        concept_trust = conn.execute(
            "SELECT trust FROM concepts WHERE id = %s", (concept,)
        ).fetchone()
    assert point_trust == ("solid",)
    assert concept_trust == ("provisional",)


def test_two_distinct_users_make_point_and_concept_solid(
    db: ScratchDatabase, user_id: int, other_id: int
) -> None:
    with db.connect() as conn:
        _, concept, first_source = _concept_and_source(conn, user_id, "page-1")
        other_source = upsert_source(conn, other_id, "page-2", "https://example.test/b", "B")
        point = upsert_point(
            conn, user_id, concept, _point_row(scope="public"), first_source, MODEL, PROMPT
        )
        upsert_point(
            conn, other_id, concept, _point_row(scope="public"), other_source, MODEL, PROMPT
        )
        point_trust = conn.execute("SELECT trust FROM kg_points WHERE id = %s", (point,)).fetchone()
        concept_trust = conn.execute(
            "SELECT trust FROM concepts WHERE id = %s", (concept,)
        ).fetchone()
    assert point_trust == ("solid",)
    assert concept_trust == ("solid",)


def test_set_trust_rejects_table_other_than_points_or_concepts(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        _, concept, _ = _concept_and_source(conn, user_id)
        with pytest.raises(ValueError, match="kg_sources"):
            set_row_trust(conn, "kg_sources", concept, "solid")
    with db.connect() as conn:
        trust = conn.execute("SELECT trust FROM concepts WHERE id = %s", (concept,)).fetchone()
    assert trust == ("provisional",)


def test_one_source_twice_stays_provisional(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn, user_id)
        point = upsert_point(conn, user_id, concept, _point_row(), source, MODEL, PROMPT)
        upsert_point(conn, user_id, concept, _point_row(), source, MODEL, PROMPT)
        point_trust = conn.execute("SELECT trust FROM kg_points WHERE id = %s", (point,)).fetchone()
        concept_trust = conn.execute(
            "SELECT trust FROM concepts WHERE id = %s", (concept,)
        ).fetchone()
    assert point_trust == ("provisional",)
    assert concept_trust == ("provisional",)


def test_rescan_of_identical_rows_keeps_counts_and_ids(db: ScratchDatabase, user_id: int) -> None:
    tables = ("kg_points", "kg_point_sources", "kg_contexts", "kg_mentions")
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn, user_id)
        ids_first = _write_page(conn, user_id, concept, source)
        counts_first = {table: _count(conn, table) for table in tables}
        ids_second = _write_page(conn, user_id, concept, source)
        counts_second = {table: _count(conn, table) for table in tables}
    assert ids_second == ids_first
    assert counts_second == counts_first


def _write_page(
    conn: psycopg.Connection[Any], user_id: int, concept: int, source: int
) -> tuple[int, int, int]:
    point = upsert_point(conn, user_id, concept, _point_row(), source, MODEL, PROMPT)
    context = upsert_context(
        conn, user_id, {"text": "Used in cytology.", "scope": "private"}, concept, None, source
    )
    mention = upsert_mention(conn, source, "Ada Lovelace")
    return point, context, mention


def test_changed_answer_updates_in_place_with_one_version_row(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn, user_id)
        point = upsert_point(conn, user_id, concept, _point_row(), source, MODEL, PROMPT)
        again = upsert_point(
            conn,
            user_id,
            concept,
            _point_row(answer="Division of the nucleus."),
            source,
            MODEL,
            PROMPT,
        )
        updates = conn.execute(
            "SELECT before, after FROM kg_versions WHERE entity = 'point' AND entity_id = %s AND op = 'update'",
            (point,),
        ).fetchall()
        answer = conn.execute("SELECT answer FROM kg_points WHERE id = %s", (point,)).fetchone()
    assert again == point
    assert answer == ("Division of the nucleus.",)
    assert len(updates) == 1
    before, after = updates[0]
    assert before == {"answer": "Cell division into two nuclei."}
    assert after == {"answer": "Division of the nucleus."}


def test_reworded_question_with_same_quote_maps_to_same_point(
    db: ScratchDatabase, user_id: int
) -> None:
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn, user_id)
        first = upsert_point(conn, user_id, concept, _point_row(), source, MODEL, PROMPT)
        reworded = upsert_point(
            conn, user_id, concept, _point_row(question="Define mitosis."), source, MODEL, PROMPT
        )
    assert reworded == first


def test_context_without_concept_goes_to_topic(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        topic, _, source = _concept_and_source(conn, user_id)
        context = upsert_context(
            conn,
            user_id,
            {"text": "Named after a naturalist.", "scope": "public"},
            None,
            topic,
            source,
        )
        stored = conn.execute(
            "SELECT concept_id, topic_id, owner_user_id FROM kg_contexts WHERE id = %s", (context,)
        ).fetchone()
    assert stored == (None, topic, None)


def test_mention_has_null_concept_and_creates_no_concept(db: ScratchDatabase, user_id: int) -> None:
    with db.connect() as conn:
        _, _, source = _concept_and_source(conn, user_id)
        concepts_before = _count(conn, "concepts")
        mention = upsert_mention(conn, source, "Ada Lovelace")
        stored = conn.execute(
            "SELECT concept_id FROM kg_mentions WHERE id = %s", (mention,)
        ).fetchone()
        concepts_after = _count(conn, "concepts")
    assert stored == (None,)
    assert concepts_after == concepts_before


def test_point_of_a_merged_concept_follows_only_the_scanning_users_merge(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        alice = create_user(conn, "merge-alice")
        bob = create_user(conn, "merge-bob")
        canonical = seed_concept(conn, "Organ", alice, topic_path=["Biology"])
        loser = seed_concept(conn, "Tissue", alice, topic_path=["Biology"])
        mark_merged(conn, alice, loser, canonical)
        stored = []
        for user, question in ((alice, "Q alice"), (bob, "Q bob")):
            source = upsert_source(conn, user, "page-m", "https://example.test/m", "M")
            row = {
                "question": question,
                "answer": "A",
                "level": "core",
                "type": "recall",
                "claim_source": None,
                "scope": "public",
                "quote": "quote",
            }
            point = upsert_point(conn, user, loser, row, source, "m1", "p1")
            stored.append(
                conn.execute("SELECT concept_id FROM kg_points WHERE id = %s", (point,)).fetchone()
            )
    assert stored == [(canonical,), (loser,)]
