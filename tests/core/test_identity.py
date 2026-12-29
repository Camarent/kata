"""Concept identity reads and trust writes (graph.identity): one test per public function.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.graph import identity
from kata_core.graph.concepts import add_name, upsert_concept, upsert_topic_path
from support.scratch_db import ScratchDatabase

USER_A = 1
USER_B = 2


def _cell(conn: psycopg.Connection[Any]) -> int:
    topic = upsert_topic_path(conn, ["Biology"])
    return upsert_concept(conn, "Cell", topic, "m1", "p1")


def _merge(conn: psycopg.Connection[Any], loser: int, winner: int) -> None:
    conn.execute("UPDATE kg_concepts SET merged_into = %s WHERE id = %s", (winner, loser))


def _point(conn: psycopg.Connection[Any], concept_id: int, owner: int | None) -> None:
    conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, "
        "identity_key, owner_user_id) VALUES (%s, 'q', 'a', 'core', 'recall', %s, %s)",
        (concept_id, f"key {concept_id} {owner}", owner),
    )


def test_concept_exists_is_true_for_a_concept_and_false_for_a_missing_id(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        cell = _cell(conn)
        present = identity.concept_exists(conn, USER_A, cell)
        absent = identity.concept_exists(conn, USER_A, cell + 1000)
    assert present is True
    assert absent is False


def test_concept_name_returns_the_stored_name(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        cell = _cell(conn)
        name = identity.concept_name(conn, USER_A, cell)
    assert name == "Cell"


def test_concept_name_raises_lookup_error_for_a_missing_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _cell(conn)
        with pytest.raises(LookupError):
            identity.concept_name(conn, USER_A, 999_999)


def test_canonical_id_follows_merged_into_to_the_live_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        winner = _cell(conn)
        loser = upsert_concept(conn, "Cyte", upsert_topic_path(conn, ["Biology"]), "m2", "p2")
        _merge(conn, loser, winner)
        canonical = identity.canonical_id(conn, USER_A, loser)
    assert canonical == winner


def test_merged_group_lists_the_row_and_every_row_merged_into_it(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        winner = _cell(conn)
        loser = upsert_concept(conn, "Cyte", upsert_topic_path(conn, ["Biology"]), "m2", "p2")
        other = upsert_concept(conn, "Sac", upsert_topic_path(conn, ["Biology"]), "m3", "p3")
        _merge(conn, loser, winner)
        group = identity.merged_group(conn, USER_A, winner)
    assert group == sorted([winner, loser])
    assert other not in group


def test_live_ids_maps_a_merged_id_to_the_live_row_and_a_missing_id_to_itself(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        winner = _cell(conn)
        loser = upsert_concept(conn, "Cyte", upsert_topic_path(conn, ["Biology"]), "m2", "p2")
        _merge(conn, loser, winner)
        live = identity.live_ids(conn, USER_A, [loser, winner, 999_999])
    assert live == {loser: winner, winner: winner, 999_999: 999_999}


def test_name_index_maps_a_name_and_an_alias_to_the_canonical_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        cell = _cell(conn)
        add_name(conn, cell, "Cyte", None, "match")
        index = identity.name_index(conn, USER_A, ["cell", "cyte", "unknown"])
    assert index == {"cell": cell, "cyte": cell}


def test_visible_trust_is_none_when_the_user_sees_no_point_of_the_concept(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        cell = _cell(conn)
        _point(conn, cell, owner=USER_B)
        trust = identity.visible_trust(conn, USER_A, cell)
    assert trust is None


def test_visible_trust_reads_the_trust_when_the_user_owns_a_point(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        cell = _cell(conn)
        _point(conn, cell, owner=USER_A)
        trust = identity.visible_trust(conn, USER_A, cell)
    assert trust is not None


def test_set_trust_writes_the_trust_of_the_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        cell = _cell(conn)
        identity.set_trust(conn, USER_A, cell, "provisional")
        row = conn.execute("SELECT trust FROM kg_concepts WHERE id = %s", (cell,)).fetchone()
    assert row is not None
    assert row[0] == "provisional"


def test_lock_concept_holds_the_row_lock_until_the_transaction_ends(db: ScratchDatabase) -> None:
    with db.connect() as holder, db.connect() as other:
        cell = _cell(holder)
        holder.commit()
        identity.lock_concept(holder, USER_A, cell)
        with pytest.raises(psycopg.errors.LockNotAvailable):
            other.execute("SELECT 1 FROM kg_concepts WHERE id = %s FOR UPDATE NOWAIT", (cell,))
