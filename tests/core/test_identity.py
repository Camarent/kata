"""Concept identity reads and trust writes (graph.identity): one test per public function.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from psycopg import sql
from kata_core.graph import identity
from kata_core.graph.identity import add_name, ensure_concept, ensure_topic_path
from support.scratch_db import ScratchDatabase


USER_A = 1
USER_B = 2


def _cell(conn: psycopg.Connection[Any]) -> int:
    topic = ensure_topic_path(conn, ["Biology"])
    return ensure_concept(conn, "Cell", topic, "m1", "p1")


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
        loser = ensure_concept(conn, "Cyte", ensure_topic_path(conn, ["Biology"]), "m2", "p2")
        _merge(conn, loser, winner)
        canonical = identity.canonical_id(conn, USER_A, loser)
    assert canonical == winner


def test_merged_group_lists_the_row_and_every_row_merged_into_it(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        winner = _cell(conn)
        loser = ensure_concept(conn, "Cyte", ensure_topic_path(conn, ["Biology"]), "m2", "p2")
        other = ensure_concept(conn, "Sac", ensure_topic_path(conn, ["Biology"]), "m3", "p3")
        _merge(conn, loser, winner)
        group = identity.merged_group(conn, USER_A, winner)
    assert group == sorted([winner, loser])
    assert other not in group


def test_live_ids_maps_a_merged_id_to_the_live_row_and_a_missing_id_to_itself(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        winner = _cell(conn)
        loser = ensure_concept(conn, "Cyte", ensure_topic_path(conn, ["Biology"]), "m2", "p2")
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


def _user(conn: psycopg.Connection[Any]) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES ('identity-user') RETURNING id").fetchone()
    assert row is not None
    return int(row[0])


def test_merge_concepts_moves_the_loser_under_the_canonical_and_records_the_answer(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        loser = ensure_concept(conn, "Cyte", ensure_topic_path(conn, ["Biology"]), "m2", "p2")
        merge_id = identity.merge_concepts(
            conn, user_id, winner, loser, quote="same thing", model="m1", prompt_version="p1"
        )
        canonical = identity.canonical_id(conn, user_id, loser)
        recorded = identity.get_concept_merge(conn, user_id, merge_id)
    assert canonical == winner
    assert recorded == {
        "id": merge_id,
        "canonical_id": winner,
        "merged_id": loser,
        "quote": "same thing",
        "model": "m1",
        "prompt_version": "p1",
        "undone": False,
    }


def test_undo_concept_merge_gives_the_loser_its_own_row_back(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        loser = ensure_concept(conn, "Cyte", ensure_topic_path(conn, ["Biology"]), "m2", "p2")
        merge_id = identity.merge_concepts(conn, user_id, winner, loser)
        identity.undo_concept_merge(conn, user_id, merge_id)
        canonical = identity.canonical_id(conn, user_id, loser)
        undone = identity.get_concept_merge(conn, user_id, merge_id)
    assert canonical == loser
    assert undone is not None
    assert undone["undone"] is True


def test_list_concept_merges_returns_active_and_undone_merges_newest_first(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        loser = ensure_concept(conn, "Cyte", ensure_topic_path(conn, ["Biology"]), "m2", "p2")
        other = ensure_concept(conn, "Sac", ensure_topic_path(conn, ["Biology"]), "m3", "p3")
        first = identity.merge_concepts(conn, user_id, winner, loser)
        identity.undo_concept_merge(conn, user_id, first)
        second = identity.merge_concepts(conn, user_id, winner, other)
        merges = identity.list_concept_merges(conn, user_id, winner)
    assert [m["id"] for m in merges] == [second, first]
    assert [m["undone"] for m in merges] == [False, True]


def test_get_concept_merge_returns_none_for_an_unknown_merge_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        found = identity.get_concept_merge(conn, USER_A, 999_999)
    assert found is None


def test_lookup_name_resolves_a_name_or_alias_to_the_canonical_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        cell = _cell(conn)
        add_name(conn, cell, "Cyte", None, "match")
        by_name = identity.lookup_name(conn, USER_A, "cell")
        by_alias = identity.lookup_name(conn, USER_A, "cyte")
        unknown = identity.lookup_name(conn, USER_A, "sac")
        empty = identity.lookup_name(conn, USER_A, "")
    assert by_name == cell
    assert by_alias == cell
    assert unknown is None
    assert empty is None


def _concept_rows(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    return conn.execute("SELECT * FROM kg_concepts ORDER BY id").fetchall()


def _merge_rows(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT entity, canonical_id, merged_id, undone_at IS NOT NULL FROM kg_merges ORDER BY id"
    ).fetchall()


def _version_ops(conn: psycopg.Connection[Any], entity: str) -> list[str]:
    rows = conn.execute(
        "SELECT op FROM kg_versions WHERE entity = %s ORDER BY id", (entity,)
    ).fetchall()
    return [str(row[0]) for row in rows]


def test_undo_concept_merge_leaves_every_concept_row_equal(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        loser = ensure_concept(conn, "Tissue", ensure_topic_path(conn, ["Biology"]), "m1", "p1")
        before = _concept_rows(conn)
        merge_id = identity.merge_concepts(conn, user_id, winner, loser)
        identity.undo_concept_merge(conn, user_id, merge_id)
        after = _concept_rows(conn)
    assert after == before


def test_undo_concept_merge_keeps_merge_row_and_writes_merge_and_undo_versions(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        loser = ensure_concept(conn, "Tissue", ensure_topic_path(conn, ["Biology"]), "m1", "p1")
        merge_id = identity.merge_concepts(conn, user_id, winner, loser)
        identity.undo_concept_merge(conn, user_id, merge_id)
        merges = _merge_rows(conn)
        ops = _version_ops(conn, "concept")
    assert merges == [("concept", winner, loser, True)]
    assert ops == ["create", "create", "merge", "undo"]


def test_merge_concepts_records_the_user_as_version_actor(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        loser = ensure_concept(conn, "Tissue", ensure_topic_path(conn, ["Biology"]), "m1", "p1")
        identity.merge_concepts(conn, user_id, winner, loser)
        actor = conn.execute(
            "SELECT actor_user_id FROM kg_versions WHERE entity = 'concept' AND op = 'merge'"
        ).fetchone()
    assert actor == (user_id,)


def test_merge_concepts_with_no_user_records_a_null_actor_and_null_answer(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        winner = _cell(conn)
        loser = ensure_concept(conn, "Tissue", ensure_topic_path(conn, ["Biology"]), "m1", "p1")
        merge_id = identity.merge_concepts(conn, None, winner, loser)
        actor = conn.execute(
            "SELECT actor_user_id FROM kg_versions WHERE entity = 'concept' AND op = 'merge'"
        ).fetchone()
        stored = conn.execute(
            "SELECT quote, model, prompt_version FROM kg_merges WHERE id = %s", (merge_id,)
        ).fetchone()
    assert actor == (None,)
    assert stored == (None, None, None)


def test_merge_concepts_follows_a_chain_to_the_last_canonical(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        topic = ensure_topic_path(conn, ["Biology"])
        a = ensure_concept(conn, "Alpha", topic, "m1", "p1")
        b = ensure_concept(conn, "Beta", topic, "m1", "p1")
        c = ensure_concept(conn, "Gamma", topic, "m1", "p1")
        identity.merge_concepts(conn, user_id, b, a)
        identity.merge_concepts(conn, user_id, c, b)
        found = identity.canonical_id(conn, user_id, a)
        middle = identity.canonical_id(conn, user_id, b)
    assert (found, middle) == (c, c)


def test_merge_concepts_refuses_a_self_merge_and_changes_no_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        a = _cell(conn)
        concepts_before = _concept_rows(conn)
        with pytest.raises(ValueError, match="into itself"):
            identity.merge_concepts(conn, user_id, a, a)
        concepts_after = _concept_rows(conn)
        merges_after = _merge_rows(conn)
    assert concepts_after == concepts_before
    assert merges_after == []


def test_merge_concepts_refuses_a_merge_into_a_merged_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        topic = ensure_topic_path(conn, ["Biology"])
        a = ensure_concept(conn, "Alpha", topic, "m1", "p1")
        b = ensure_concept(conn, "Beta", topic, "m1", "p1")
        c = ensure_concept(conn, "Gamma", topic, "m1", "p1")
        identity.merge_concepts(conn, user_id, b, a)
        concepts_before = _concept_rows(conn)
        merges_before = _merge_rows(conn)
        with pytest.raises(ValueError, match="merge into its canonical"):
            identity.merge_concepts(conn, user_id, a, c)
        concepts_after = _concept_rows(conn)
        merges_after = _merge_rows(conn)
    assert concepts_after == concepts_before
    assert merges_after == merges_before


def test_merge_concepts_refuses_a_second_active_merge_of_the_same_loser(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        topic = ensure_topic_path(conn, ["Biology"])
        a = ensure_concept(conn, "Alpha", topic, "m1", "p1")
        b = ensure_concept(conn, "Beta", topic, "m1", "p1")
        c = ensure_concept(conn, "Gamma", topic, "m1", "p1")
        identity.merge_concepts(conn, user_id, b, a)
        concepts_before = _concept_rows(conn)
        merges_before = _merge_rows(conn)
        with pytest.raises(ValueError, match="already has an active merge"):
            identity.merge_concepts(conn, user_id, c, a)
        concepts_after = _concept_rows(conn)
        merges_after = _merge_rows(conn)
    assert concepts_after == concepts_before
    assert merges_after == merges_before


def test_merge_concepts_turns_an_insert_race_into_a_value_error(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        topic = ensure_topic_path(conn, ["Biology"])
        a = ensure_concept(conn, "Alpha", topic, "m1", "p1")
        b = ensure_concept(conn, "Beta", topic, "m1", "p1")
        c = ensure_concept(conn, "Gamma", topic, "m1", "p1")
        identity.merge_concepts(conn, user_id, b, a)
        concepts_before = _concept_rows(conn)
        merges_before = _merge_rows(conn)
        # Hide the active merge from the SELECT check so the unique index is the only guard.
        monkeypatch.setattr("kata_core.graph.identity._merged_into", lambda *_args: None)
        with pytest.raises(ValueError, match="already has an active merge"):
            identity.merge_concepts(conn, user_id, c, a)
        concepts_after = _concept_rows(conn)
        merges_after = _merge_rows(conn)
    assert concepts_after == concepts_before
    assert merges_after == merges_before


def _rows(conn: psycopg.Connection[Any], table: str) -> list[tuple[Any, ...]]:
    return conn.execute(
        sql.SQL("SELECT * FROM {} ORDER BY id").format(sql.Identifier(table))
    ).fetchall()


def _graph_point(conn: psycopg.Connection[Any], concept_id: int, question: str) -> int:
    row = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, %s, 'answer', 'core', 'recall', %s) RETURNING id",
        (concept_id, question, question),
    ).fetchone()
    assert row is not None
    return int(row[0])


def test_point_merge_then_undo_leaves_every_point_row_equal(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        concept = _cell(conn)
        canonical = _graph_point(conn, concept, "What is a cell?")
        loser = _graph_point(conn, concept, "Define a cell")
        before = _rows(conn, "kg_points")
        merge_id = identity.merge(conn, "point", canonical, loser, None)
        identity.undo_merge(conn, "point", merge_id, None)
        after = _rows(conn, "kg_points")
        merges = _merge_rows(conn)
        ops = _version_ops(conn, "point")
    assert after == before
    assert merges == [("point", canonical, loser, True)]
    assert ops == ["merge", "undo"]


def test_topic_merge_then_undo_leaves_every_topic_row_equal(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        canonical = ensure_topic_path(conn, ["Biology"])
        loser = ensure_topic_path(conn, ["Life science"])
        before = _rows(conn, "kg_topics")
        merge_id = identity.merge(conn, "topic", canonical, loser, None)
        identity.undo_merge(conn, "topic", merge_id, None)
        after = _rows(conn, "kg_topics")
        merges = _merge_rows(conn)
        ops = _version_ops(conn, "topic")
    assert after == before
    assert merges == [("topic", canonical, loser, True)]
    assert ops == ["create", "create", "merge", "undo"]
