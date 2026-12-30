"""Concept identity reads and trust writes (graph.identity): one test per public function.

Runs against a real Postgres scratch database; every test gets its own migrated database.
Merges are per-user rows in concept_merges, recorded through storage.concept_merges.record_merge.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.graph import identity, merges, reads
from kata_core.graph.concept_vectors import nearest, refresh_vector
from kata_core.graph.identity import add_name, ensure_concept, ensure_topic_path
from kata_core.graph.match_apply import apply_answer
from kata_core.retrieval.embedder import FakeEmbedder
from support.scratch_db import ScratchDatabase

USER_A = 1
USER_B = 2


def _user(conn: psycopg.Connection[Any], name: str = "identity-user") -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _cell(conn: psycopg.Connection[Any]) -> int:
    topic = ensure_topic_path(conn, ["Biology", "Cells"])
    return ensure_concept(conn, "Cell", topic, "m1", "p1")


def _merge(conn: psycopg.Connection[Any], user_id: int, loser: int, winner: int) -> None:
    merges.merge_concepts(conn, user_id, winner, loser)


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


def test_canonical_id_follows_the_active_merge_to_the_live_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Cyte", topic, "m2", "p2")
        _merge(conn, user_id, loser, winner)
        canonical = identity.canonical_id(conn, user_id, loser)
    assert canonical == winner


def test_merged_group_lists_the_row_and_every_row_merged_into_it(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Cyte", topic, "m2", "p2")
        other = ensure_concept(conn, "Sac", topic, "m3", "p3")
        _merge(conn, user_id, loser, winner)
        group = identity.merged_group(conn, user_id, winner)
    assert group == sorted([winner, loser])
    assert other not in group


def test_live_ids_maps_a_merged_id_to_the_live_row_and_a_missing_id_to_itself(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Cyte", topic, "m2", "p2")
        _merge(conn, user_id, loser, winner)
        live = identity.live_ids(conn, user_id, [loser, winner, 999_999])
    assert live == {loser: winner, winner: winner, 999_999: 999_999}


def test_name_index_maps_a_label_and_an_alias_to_the_canonical_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        cell = _cell(conn)
        add_name(conn, cell, "Cyte", None, "match")
        index = identity.name_index(conn, USER_A, ["cell", "cyte", "unknown"])
    assert index == {"cell": cell, "cyte": cell}


def test_every_name_resolver_gives_a_label_over_a_lower_id_alias(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        alias_holder = ensure_concept(conn, "Cell", topic, "m1", "p1")
        label_holder = ensure_concept(conn, "Sac", topic, "m2", "p2")
        add_name(conn, alias_holder, "X", None, "match")
        conn.execute("UPDATE concepts SET label = 'X' WHERE id = %s", (label_holder,))
        assert alias_holder < label_holder
        index = identity.name_index(conn, USER_A, ["x"])
        by_lookup = identity.lookup_name(conn, USER_A, "x")
        by_find = identity.find_concept(conn, "x", user_id=USER_A)
        by_label = identity.concept_id_by_norm_name(conn, "x", user_id=USER_A)
    assert index == {"x": label_holder}
    assert by_lookup == label_holder
    assert by_find == label_holder
    assert by_label == label_holder


def test_same_name_ids_matches_label_and_alias_in_one_topic(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        cell = ensure_concept(conn, "Cell", topic, "m1", "p1")
        sac = ensure_concept(conn, "Sac", topic, "m2", "p2")
        vesicle = ensure_concept(conn, "Vesicle", topic, "m3", "p3")
        add_name(conn, sac, "Cell", None, "match")
        found_from_cell = identity.same_name_ids(conn, USER_A, cell)
        found_from_sac = identity.same_name_ids(conn, USER_A, sac)
        found_from_vesicle = identity.same_name_ids(conn, USER_A, vesicle)
    assert found_from_cell == [sac]
    assert found_from_sac == [cell]
    assert found_from_vesicle == []


def test_same_name_ids_ignores_other_topics(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        cells = ensure_topic_path(conn, ["Biology", "Cells"])
        genes = ensure_topic_path(conn, ["Biology", "Genes"])
        cell = ensure_concept(conn, "Cell", cells, "m1", "p1")
        gene = ensure_concept(conn, "Gene", genes, "m2", "p2")
        add_name(conn, gene, "Cell", None, "match")
        found = identity.same_name_ids(conn, USER_A, cell)
    assert found == []


def test_same_name_ids_hides_other_users_rows(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_a = _user(conn, "owner-user")
        user_b = _user(conn, "other-user")
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        cell = ensure_concept(conn, "Cell", topic, "m1", "p1")
        private = conn.execute(
            "INSERT INTO concepts (topic_id, label, owner_user_id) VALUES (%s, 'Cell', %s) RETURNING id",
            (topic, user_b),
        ).fetchone()
        assert private is not None
        private_id = int(private[0])
        found_for_a = identity.same_name_ids(conn, user_a, cell)
        found_for_b = identity.same_name_ids(conn, user_b, private_id)
    assert found_for_a == []
    assert found_for_b == [cell]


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
        row = conn.execute("SELECT trust FROM concepts WHERE id = %s", (cell,)).fetchone()
    assert row is not None
    assert row[0] == "provisional"


def test_lock_concept_holds_the_row_lock_until_the_transaction_ends(db: ScratchDatabase) -> None:
    with db.connect() as holder, db.connect() as other:
        cell = _cell(holder)
        holder.commit()
        identity.lock_concept(holder, USER_A, cell)
        with pytest.raises(psycopg.errors.LockNotAvailable):
            other.execute("SELECT 1 FROM concepts WHERE id = %s FOR UPDATE NOWAIT", (cell,))


def test_merge_concepts_records_the_merge_for_the_user_and_the_answer(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Cyte", topic, "m2", "p2")
        merge_id = merges.merge_concepts(
            conn, user_id, winner, loser, quote="same thing", model="m1", prompt_version="p1"
        )
        canonical = identity.canonical_id(conn, user_id, loser)
        recorded = merges.get_concept_merge(conn, user_id, merge_id)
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


def test_ensure_concept_returns_the_canonical_id_when_the_page_id_was_merged_away(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Cyte", topic, "m2", "p2")
        merges.merge_concepts(
            conn, user_id, winner, loser, quote="q", model="m1", prompt_version="p1"
        )
        resolved = ensure_concept(
            conn, "Cell", topic, "m1", "p1", page_concept_id=loser, user_id=user_id
        )
    assert resolved == winner


def test_undo_concept_merge_gives_the_loser_its_own_row_back(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Cyte", topic, "m2", "p2")
        merge_id = merges.merge_concepts(conn, user_id, winner, loser)
        merges.undo_concept_merge(conn, user_id, merge_id)
        merges.undo_concept_merge(conn, user_id, merge_id)
        canonical = identity.canonical_id(conn, user_id, loser)
        undone = merges.get_concept_merge(conn, user_id, merge_id)
        undo_rows = conn.execute(
            "SELECT entity_id FROM kg_versions WHERE entity = 'concept' AND op = 'undo'"
        ).fetchall()
    assert undo_rows == [(loser,)]
    assert canonical == loser
    assert undone is not None
    assert undone["undone"] is True


def test_list_concept_merges_returns_active_and_undone_merges_newest_first(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Cyte", topic, "m2", "p2")
        other = ensure_concept(conn, "Sac", topic, "m3", "p3")
        first = merges.merge_concepts(conn, user_id, winner, loser)
        merges.undo_concept_merge(conn, user_id, first)
        second = merges.merge_concepts(conn, user_id, winner, other)
        listed = merges.list_concept_merges(conn, user_id, winner)
    assert [m["id"] for m in listed] == [second, first]
    assert [m["undone"] for m in listed] == [False, True]


def test_get_concept_merge_returns_none_for_an_unknown_merge_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        found = merges.get_concept_merge(conn, USER_A, 999_999)
    assert found is None


def test_lookup_name_resolves_a_label_or_alias_to_the_canonical_row(db: ScratchDatabase) -> None:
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
    return conn.execute("SELECT * FROM concepts ORDER BY id").fetchall()


def _merge_rows(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT user_id, canonical_id, merged_id, undone_at IS NOT NULL FROM concept_merges ORDER BY id"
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
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Tissue", topic, "m1", "p1")
        before = _concept_rows(conn)
        merge_id = merges.merge_concepts(conn, user_id, winner, loser)
        merges.undo_concept_merge(conn, user_id, merge_id)
        after = _concept_rows(conn)
    assert after == before


def test_undo_concept_merge_keeps_merge_row_and_writes_merge_and_undo_versions(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Tissue", topic, "m1", "p1")
        merge_id = merges.merge_concepts(conn, user_id, winner, loser)
        merges.undo_concept_merge(conn, user_id, merge_id)
        rows = _merge_rows(conn)
        ops = _version_ops(conn, "concept")
    assert rows == [(user_id, winner, loser, True)]
    assert ops == ["create", "create", "merge", "undo"]


def test_merge_concepts_records_the_user_as_version_actor(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Tissue", topic, "m1", "p1")
        merges.merge_concepts(conn, user_id, winner, loser)
        actor = conn.execute(
            "SELECT actor_user_id FROM kg_versions WHERE entity = 'concept' AND op = 'merge'"
        ).fetchone()
    assert actor == (user_id,)


def test_merge_concepts_without_a_user_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        winner = _cell(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        loser = ensure_concept(conn, "Tissue", topic, "m1", "p1")
        with pytest.raises(ValueError, match="actor_user_id is required"):
            merges.merge_concepts(conn, None, winner, loser)
        assert _merge_rows(conn) == []


def test_merge_concepts_refuses_a_chain_and_changes_no_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        a = ensure_concept(conn, "Alpha", topic, "m1", "p1")
        b = ensure_concept(conn, "Beta", topic, "m1", "p1")
        c = ensure_concept(conn, "Gamma", topic, "m1", "p1")
        merges.merge_concepts(conn, user_id, a, b)
        with pytest.raises(ValueError, match="merges do not chain"):
            merges.merge_concepts(conn, user_id, b, c)
        assert identity.canonical_id(conn, user_id, b) == a
        assert identity.canonical_id(conn, user_id, c) == c


def test_merge_concepts_refuses_a_self_merge_and_changes_no_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        a = _cell(conn)
        concepts_before = _concept_rows(conn)
        with pytest.raises(ValueError, match="into itself"):
            merges.merge_concepts(conn, user_id, a, a)
        concepts_after = _concept_rows(conn)
        merges_after = _merge_rows(conn)
    assert concepts_after == concepts_before
    assert merges_after == []


def test_merge_concepts_refuses_a_merge_into_a_merged_row(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        a = ensure_concept(conn, "Alpha", topic, "m1", "p1")
        b = ensure_concept(conn, "Beta", topic, "m1", "p1")
        c = ensure_concept(conn, "Gamma", topic, "m1", "p1")
        merges.merge_concepts(conn, user_id, a, b)
        concepts_before = _concept_rows(conn)
        merges_before = _merge_rows(conn)
        with pytest.raises(ValueError, match="is merged; merges do not chain"):
            merges.merge_concepts(conn, user_id, b, c)
        assert _concept_rows(conn) == concepts_before
        assert _merge_rows(conn) == merges_before


def test_merge_concepts_refuses_a_second_active_merge_of_the_same_loser(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        a = ensure_concept(conn, "Alpha", topic, "m1", "p1")
        b = ensure_concept(conn, "Beta", topic, "m1", "p1")
        c = ensure_concept(conn, "Gamma", topic, "m1", "p1")
        merges.merge_concepts(conn, user_id, a, b)
        merges_before = _merge_rows(conn)
        with pytest.raises(ValueError, match="already has an active merge"):
            merges.merge_concepts(conn, user_id, c, b)
        assert _merge_rows(conn) == merges_before


def test_merge_concepts_turns_an_insert_race_into_a_value_error(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        topic = ensure_topic_path(conn, ["Biology", "Cells"])
        a = ensure_concept(conn, "Alpha", topic, "m1", "p1")
        b = ensure_concept(conn, "Beta", topic, "m1", "p1")
        merges.merge_concepts(conn, user_id, a, b)
        merges_before = _merge_rows(conn)
        # Hide the active merge from the SELECT checks so the unique index is the only guard.
        monkeypatch.setattr(
            "kata_core.storage.concept_merges._is_merged_in_active_merge", lambda *_args: False
        )
        monkeypatch.setattr(
            "kata_core.storage.concept_merges._is_canonical_of_active_merge", lambda *_args: False
        )
        with pytest.raises(ValueError, match="already has an active merge"):
            merges.merge_concepts(conn, user_id, a, b)
        assert _merge_rows(conn) == merges_before


def test_point_and_topic_merges_are_refused_in_the_one_concept_store(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        with pytest.raises(ValueError, match="only per-user concept merges remain"):
            merges.merge(conn, "point", 1, 2, user_id)
        with pytest.raises(ValueError, match="only per-user concept merges remain"):
            merges.merge(conn, "topic", 1, 2, user_id)


def test_live_topic_rows_lists_category_nodes_over_topic_nodes(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        topic_id = ensure_topic_path(conn, ["Biology", "Cells"])
        rows = reads.live_topic_rows(conn, USER_A)
    by_id = {int(r[0]): (r[1], r[2]) for r in rows}
    parent_id, topic_label = by_id[topic_id]
    assert topic_label == "Cells"
    assert (
        parent_id is not None and int(parent_id) < 0
    )  # the topic's parent is minus its category id
    category_parent, category_name = by_id[int(parent_id)]
    assert category_parent is None
    assert category_name == "Biology"


def _owned_concept(
    conn: psycopg.Connection[Any], user_id: int, topic_path: list[str], name: str
) -> int:
    concept_id = ensure_concept(conn, name, ensure_topic_path(conn, topic_path), "m1", "p1")
    _point(conn, concept_id, user_id)
    return concept_id


def _same_answer(conn: psycopg.Connection[Any], user_id: int, a_id: int, b_id: int) -> None:
    apply_answer(conn, user_id, a_id, b_id, "same", 0.9, "quote", "m1", "p1")


def test_same_answer_across_topics_stores_a_related_edge_and_no_merge(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        cell = _owned_concept(conn, user_id, ["Biology"], "Cell")
        force = _owned_concept(conn, user_id, ["Physics"], "Force")
        _same_answer(conn, user_id, cell, force)
        kinds = conn.execute(
            "SELECT kind FROM kg_edges WHERE from_concept_id = %s AND to_concept_id = %s",
            (cell, force),
        ).fetchall()
        merged = identity.canonical_id(conn, user_id, force)
    assert [str(row[0]) for row in kinds] == ["related"]
    assert merged == force


def test_same_answer_swaps_the_pair_when_only_the_loser_is_canonical(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        cell = _owned_concept(conn, user_id, ["Biology"], "Cell")
        organelle = _owned_concept(conn, user_id, ["Biology"], "Organelle")
        nucleus = _owned_concept(conn, user_id, ["Biology"], "Nucleus")
        merges.merge_concepts(conn, user_id, organelle, nucleus)
        _same_answer(conn, user_id, cell, organelle)
        canonical = identity.canonical_id(conn, user_id, cell)
    assert canonical == organelle


def test_undone_merge_pair_is_decided_and_writes_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user_id = _user(conn)
        cell = _owned_concept(conn, user_id, ["Biology"], "Cell")
        organelle = _owned_concept(conn, user_id, ["Biology"], "Organelle")
        merge_id = merges.merge_concepts(conn, user_id, cell, organelle)
        merges.undo_concept_merge(conn, user_id, merge_id)
        _same_answer(conn, user_id, cell, organelle)
        merge_rows = conn.execute(
            "SELECT count(*) FROM concept_merges WHERE user_id = %s", (user_id,)
        ).fetchone()
        edge_rows = conn.execute("SELECT count(*) FROM kg_edges").fetchone()
    assert merge_rows == (1,)
    assert edge_rows == (0,)


def _private_concept(conn: psycopg.Connection[Any], owner: int, topic_id: int, name: str) -> int:
    concept_id = _insert_concept(conn, topic_id, name, owner)
    _point(conn, concept_id, owner)
    return concept_id


def _shared_concept(conn: psycopg.Connection[Any], topic_id: int, name: str) -> int:
    concept_id = _insert_concept(conn, topic_id, name, None)
    _point(conn, concept_id, None)
    return concept_id


def _insert_concept(
    conn: psycopg.Connection[Any], topic_id: int, name: str, owner: int | None
) -> int:
    row = conn.execute(
        "INSERT INTO concepts (topic_id, label, owner_user_id) VALUES (%s, %s, %s) RETURNING id",
        (topic_id, name, owner),
    ).fetchone()
    assert row is not None
    return int(row[0])


def test_nearest_skips_another_users_private_concept_and_keeps_own_and_shared(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ana = _user(conn, "ana")
        ben = _user(conn, "ben")
        topic = ensure_topic_path(conn, ["Biology"])
        embedder = FakeEmbedder(384)
        organ = _private_concept(conn, ana, topic, "Organ")
        tissue = _private_concept(conn, ana, topic, "Tissue")
        cell = _shared_concept(conn, topic, "Cell")
        secret = _private_concept(conn, ben, topic, "Secret")
        for concept, owner in ((organ, ana), (tissue, ana), (secret, ben)):
            refresh_vector(conn, owner, embedder, concept)
        refresh_vector(conn, ana, embedder, cell)
        result = nearest(conn, ana, embedder, organ, 5)
    assert set(result) == {tissue, cell}
