"""Graph points, contexts and mentions (T3): scope, claims, trust, rescans, topic and mention targets.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.graph.concepts import upsert_source
from kata_core.graph.identity import ensure_concept, ensure_topic_path
from kata_core.graph.contexts import upsert_context, upsert_mention
from kata_core.graph.points import set_row_trust, upsert_point
from support.scratch_db import ScratchDatabase

USER = 7
MODEL = "m1"
PROMPT = "p1"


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
    conn: psycopg.Connection[Any], page_key: str = "page-1"
) -> tuple[int, int, int]:
    topic = ensure_topic_path(conn, ["Biology"])
    concept = ensure_concept(conn, "Mitosis", topic, MODEL, PROMPT)
    source = upsert_source(conn, USER, page_key, "https://example.test/a", "A")
    return topic, concept, source


@pytest.mark.parametrize(
    ("overrides", "expected_owner"),
    [
        pytest.param({"scope": "public"}, None, id="public-is-shared"),
        pytest.param({"scope": "private"}, USER, id="private-is-owned"),
        pytest.param({"scope": "secret"}, USER, id="unknown-is-owned"),
        pytest.param({"scope": None}, USER, id="missing-is-owned"),
    ],
)
def test_scope_sets_owner_public_null_otherwise_scanning_user(
    db: ScratchDatabase, overrides: dict[str, Any], expected_owner: int | None
) -> None:
    row = _point_row(**overrides)
    if overrides["scope"] is None:
        del row["scope"]
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn)
        point = upsert_point(conn, USER, concept, row, source, MODEL, PROMPT)
        owner = conn.execute(
            "SELECT owner_user_id FROM kg_points WHERE id = %s", (point,)
        ).fetchone()
    assert owner == (expected_owner,)


def test_claim_source_is_kept_and_plain_point_has_null(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn)
        claim = upsert_point(
            conn,
            USER,
            concept,
            _point_row(question="Q1", claim_source="Ada"),
            source,
            MODEL,
            PROMPT,
        )
        plain = upsert_point(conn, USER, concept, _point_row(question="Q2"), source, MODEL, PROMPT)
        stored = dict(
            conn.execute(
                "SELECT id, claim_source FROM kg_points WHERE id IN (%s, %s)", (claim, plain)
            ).fetchall()
        )
    assert stored == {claim: "Ada", plain: None}


def test_two_sources_of_one_user_make_point_solid_but_concept_provisional(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        _, concept, first_source = _concept_and_source(conn, "page-1")
        second_source = upsert_source(conn, USER, "page-2", "https://example.test/b", "B")
        point = upsert_point(
            conn, USER, concept, _point_row(scope="public"), first_source, MODEL, PROMPT
        )
        upsert_point(conn, USER, concept, _point_row(scope="public"), second_source, MODEL, PROMPT)
        point_trust = conn.execute("SELECT trust FROM kg_points WHERE id = %s", (point,)).fetchone()
        concept_trust = conn.execute(
            "SELECT trust FROM kg_concepts WHERE id = %s", (concept,)
        ).fetchone()
    assert point_trust == ("solid",)
    assert concept_trust == ("provisional",)


def test_two_distinct_users_make_point_and_concept_solid(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, concept, first_source = _concept_and_source(conn, "page-1")
        other_source = upsert_source(conn, USER + 1, "page-2", "https://example.test/b", "B")
        point = upsert_point(
            conn, USER, concept, _point_row(scope="public"), first_source, MODEL, PROMPT
        )
        upsert_point(
            conn, USER + 1, concept, _point_row(scope="public"), other_source, MODEL, PROMPT
        )
        point_trust = conn.execute("SELECT trust FROM kg_points WHERE id = %s", (point,)).fetchone()
        concept_trust = conn.execute(
            "SELECT trust FROM kg_concepts WHERE id = %s", (concept,)
        ).fetchone()
    assert point_trust == ("solid",)
    assert concept_trust == ("solid",)


def test_set_trust_rejects_table_other_than_points_or_concepts(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, concept, _ = _concept_and_source(conn)
        with pytest.raises(ValueError, match="kg_sources"):
            set_row_trust(conn, "kg_sources", concept, "solid")
    with db.connect() as conn:
        trust = conn.execute("SELECT trust FROM kg_concepts WHERE id = %s", (concept,)).fetchone()
    assert trust == ("provisional",)


def test_one_source_twice_stays_provisional(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn)
        point = upsert_point(conn, USER, concept, _point_row(), source, MODEL, PROMPT)
        upsert_point(conn, USER, concept, _point_row(), source, MODEL, PROMPT)
        point_trust = conn.execute("SELECT trust FROM kg_points WHERE id = %s", (point,)).fetchone()
        concept_trust = conn.execute(
            "SELECT trust FROM kg_concepts WHERE id = %s", (concept,)
        ).fetchone()
    assert point_trust == ("provisional",)
    assert concept_trust == ("provisional",)


def test_rescan_of_identical_rows_keeps_counts_and_ids(db: ScratchDatabase) -> None:
    tables = ("kg_points", "kg_point_sources", "kg_contexts", "kg_mentions")
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn)
        ids_first = _write_page(conn, concept, source)
        counts_first = {table: _count(conn, table) for table in tables}
        ids_second = _write_page(conn, concept, source)
        counts_second = {table: _count(conn, table) for table in tables}
    assert ids_second == ids_first
    assert counts_second == counts_first


def _write_page(conn: psycopg.Connection[Any], concept: int, source: int) -> tuple[int, int, int]:
    point = upsert_point(conn, USER, concept, _point_row(), source, MODEL, PROMPT)
    context = upsert_context(
        conn, USER, {"text": "Used in cytology.", "scope": "private"}, concept, None, source
    )
    mention = upsert_mention(conn, source, "Ada Lovelace")
    return point, context, mention


def test_changed_answer_updates_in_place_with_one_version_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn)
        point = upsert_point(conn, USER, concept, _point_row(), source, MODEL, PROMPT)
        again = upsert_point(
            conn,
            USER,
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


def test_reworded_question_with_same_quote_maps_to_same_point(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, concept, source = _concept_and_source(conn)
        first = upsert_point(conn, USER, concept, _point_row(), source, MODEL, PROMPT)
        reworded = upsert_point(
            conn, USER, concept, _point_row(question="Define mitosis."), source, MODEL, PROMPT
        )
    assert reworded == first


def test_context_without_concept_goes_to_topic(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic, _, source = _concept_and_source(conn)
        context = upsert_context(
            conn,
            USER,
            {"text": "Named after a naturalist.", "scope": "public"},
            None,
            topic,
            source,
        )
        stored = conn.execute(
            "SELECT concept_id, topic_id, owner_user_id FROM kg_contexts WHERE id = %s", (context,)
        ).fetchone()
    assert stored == (None, topic, None)


def test_mention_has_null_concept_and_creates_no_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, _, source = _concept_and_source(conn)
        concepts_before = _count(conn, "kg_concepts")
        mention = upsert_mention(conn, source, "Ada Lovelace")
        stored = conn.execute(
            "SELECT concept_id FROM kg_mentions WHERE id = %s", (mention,)
        ).fetchone()
        concepts_after = _count(conn, "kg_concepts")
    assert stored == (None,)
    assert concepts_after == concepts_before
