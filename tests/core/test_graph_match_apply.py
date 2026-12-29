"""Apply step of concept matching: merge, edge, name table, unsure queue, idempotence.

Runs against a real Postgres scratch database; every test gets its own migrated database.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest
from kata_core.graph.concepts import returned_id, upsert_source
from kata_core.graph.identity import (
    canonical_id,
    ensure_concept,
    ensure_topic_path,
    lookup_name,
)
from kata_core.graph.merges import list_concept_merges
from kata_core.graph.match_apply import (
    accept_question,
    apply_answer,
    reject_question,
)
from kata_core.graph.normalise import norm
from kata_core.storage.concept_merges import undo_merge
from kata_core.storage.users import create_user
from support.concepts import seed_concept
from support.scratch_db import ScratchDatabase

MODEL = "match-model"
PROMPT = "match-prompt-v1"
SURE = 0.95
UNSURE = 0.3


def _setup(conn: psycopg.Connection[Any]) -> tuple[int, int]:
    """Return (source id, user id) for the scratch database; the user row exists before any seed."""
    user_id = create_user(conn, "match-user")
    source_id = upsert_source(conn, user_id, "page-1", "https://example.org/1", "One")
    return source_id, user_id


def _concept(conn: psycopg.Connection[Any], name: str, user_id: int) -> int:
    return seed_concept(conn, name, user_id, topic_path=["Biology"])


def _rows(
    conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()
) -> list[tuple[Any, ...]]:
    return [tuple(row) for row in conn.execute(sql, params).fetchall()]


def test_same_at_high_confidence_merges_loser_into_canonical(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)

        apply_answer(conn, user_id, mitosis, division, "same", SURE, "a quote", MODEL, PROMPT)

        assert canonical_id(conn, user_id, division) == mitosis


def test_same_merge_records_quote_model_and_prompt_version(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)

        apply_answer(conn, user_id, mitosis, division, "same", SURE, "a quote", MODEL, PROMPT)
        merges = list_concept_merges(conn, user_id, division)

    assert [(m["quote"], m["model"], m["prompt_version"]) for m in merges] == [
        ("a quote", MODEL, PROMPT)
    ]


def test_same_merge_adds_loser_name_to_name_table(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)

        apply_answer(conn, user_id, mitosis, division, "same", SURE, "q", MODEL, PROMPT)
        aliases = _rows(conn, "SELECT alias FROM concept_aliases WHERE concept_id = %s", (mitosis,))

    assert aliases == [("Cell division",)]


@pytest.mark.parametrize("answer", ["example_of", "part_of", "requires", "related"])
def test_non_same_answer_at_high_confidence_upserts_edge_without_merge(
    db: ScratchDatabase, answer: str
) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        cells = _concept(conn, "Cells", user_id)

        apply_answer(conn, user_id, mitosis, cells, answer, SURE, "edge quote", MODEL, PROMPT)
        edges = _rows(
            conn, "SELECT from_concept_id, to_concept_id, kind, quote, status FROM kg_edges"
        )
        merged = _rows(conn, "SELECT id FROM concept_merges")

    assert edges == [(mitosis, cells, answer, "edge quote", "auto")]
    assert merged == []


def test_low_confidence_inserts_one_open_question_and_changes_nothing_else(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        before = _rows(conn, "SELECT id FROM concepts ORDER BY id")

        apply_answer(conn, user_id, mitosis, division, "same", UNSURE, "q", MODEL, PROMPT)
        questions = _rows(
            conn, "SELECT from_concept_id, to_concept_id, answer, state FROM kg_match_questions"
        )
        after = _rows(conn, "SELECT id FROM concepts ORDER BY id")
        merges = _rows(conn, "SELECT id FROM concept_merges")
        edges = _rows(conn, "SELECT id FROM kg_edges")

    assert questions == [(mitosis, division, "same", "open")]
    assert after == before
    assert merges == []
    assert edges == []


def test_accept_question_applies_the_answer(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, mitosis, division, "same", UNSURE, "q", MODEL, PROMPT)
        question_id = _rows(conn, "SELECT id FROM kg_match_questions")[0][0]

        accept_question(conn, user_id, question_id)

        assert canonical_id(conn, user_id, division) == mitosis
        state = _rows(conn, "SELECT state FROM kg_match_questions WHERE id = %s", (question_id,))
    assert state == [("accepted",)]


def test_reject_question_marks_rejected_and_applies_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, mitosis, division, "same", UNSURE, "q", MODEL, PROMPT)
        question_id = _rows(conn, "SELECT id FROM kg_match_questions")[0][0]

        reject_question(conn, user_id, question_id)

        assert canonical_id(conn, user_id, division) == division
        state = _rows(conn, "SELECT state FROM kg_match_questions WHERE id = %s", (question_id,))
    assert state == [("rejected",)]


def test_rejected_pair_is_never_asked_again(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, mitosis, division, "same", UNSURE, "q", MODEL, PROMPT)
        question_id = _rows(conn, "SELECT id FROM kg_match_questions")[0][0]
        reject_question(conn, user_id, question_id)

        apply_answer(conn, user_id, mitosis, division, "same", UNSURE, "q again", MODEL, PROMPT)
        questions = _rows(conn, "SELECT answer, state FROM kg_match_questions")

    assert questions == [("same", "rejected")]


def test_undone_merge_pair_is_refused_without_failing_the_match(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, mitosis, division, "same", SURE, "q", MODEL, PROMPT)
        merge_id = _rows(conn, "SELECT id FROM concept_merges")[0][0]
        undo_merge(conn, user_id, merge_id)

        apply_answer(conn, user_id, mitosis, division, "same", SURE, "q again", MODEL, PROMPT)
        merges = _rows(conn, "SELECT id, undone_at IS NULL FROM concept_merges")
        edges = _rows(conn, "SELECT id FROM kg_edges")

    assert merges == [(merge_id, False)]
    assert edges == []


def test_accepting_question_for_undone_merge_pair_closes_it_without_a_write(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, mitosis, division, "same", SURE, "q", MODEL, PROMPT)
        merge_id = _rows(conn, "SELECT id FROM concept_merges")[0][0]
        undo_merge(conn, user_id, merge_id)
        apply_answer(conn, user_id, mitosis, division, "same", UNSURE, "q again", MODEL, PROMPT)
        question_id = _rows(conn, "SELECT id FROM kg_match_questions")[0][0]

        accept_question(conn, user_id, question_id)
        state = _rows(conn, "SELECT state FROM kg_match_questions WHERE id = %s", (question_id,))
        merges = _rows(conn, "SELECT id FROM concept_merges WHERE undone_at IS NULL")
        edges = _rows(conn, "SELECT id FROM kg_edges")

    assert state == [("accepted",)]
    assert merges == []
    assert edges == []


def test_reverse_pair_of_rejected_same_is_never_asked_again(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, mitosis, division, "same", UNSURE, "q", MODEL, PROMPT)
        question_id = _rows(conn, "SELECT id FROM kg_match_questions")[0][0]
        reject_question(conn, user_id, question_id)

        apply_answer(conn, user_id, division, mitosis, "same", UNSURE, "q again", MODEL, PROMPT)
        questions = _rows(conn, "SELECT answer, state FROM kg_match_questions")

    assert questions == [("same", "rejected")]


def test_reverse_pair_of_open_same_still_queues_low_confidence_answer(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, division, mitosis, "same", UNSURE, "q", MODEL, PROMPT)

        apply_answer(conn, user_id, mitosis, division, "same", UNSURE, "q again", MODEL, PROMPT)
        questions = _rows(
            conn, "SELECT from_concept_id, to_concept_id, answer, state FROM kg_match_questions"
        )

    assert questions == [
        (division, mitosis, "same", "open"),
        (mitosis, division, "same", "open"),
    ]


def test_deciding_missing_question_raises_lookup_error(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        with pytest.raises(LookupError, match="does not exist"):
            accept_question(conn, user_id, 999_999)
        with pytest.raises(LookupError, match="does not exist"):
            reject_question(conn, user_id, 999_999)


def test_rejecting_accepted_question_raises_value_error(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, mitosis, division, "same", UNSURE, "q", MODEL, PROMPT)
        question_id = _rows(conn, "SELECT id FROM kg_match_questions")[0][0]
        accept_question(conn, user_id, question_id)

        with pytest.raises(ValueError, match="only an open question can be decided"):
            reject_question(conn, user_id, question_id)
        state = _rows(conn, "SELECT state FROM kg_match_questions WHERE id = %s", (question_id,))
    assert state == [("accepted",)]


def test_reverse_pair_of_rejected_example_of_is_never_asked_again(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, mitosis, division, "example_of", UNSURE, "q", MODEL, PROMPT)
        question_id = _rows(conn, "SELECT id FROM kg_match_questions")[0][0]
        reject_question(conn, user_id, question_id)

        apply_answer(
            conn, user_id, division, mitosis, "example_of", UNSURE, "q again", MODEL, PROMPT
        )
        questions = _rows(conn, "SELECT answer, state FROM kg_match_questions")

    assert questions == [("example_of", "rejected")]


def test_lookup_name_resolves_exact_repeat_of_concept_name(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)

        found = lookup_name(conn, user_id, norm("  MITOSIS "))

    assert found == mitosis


def test_lookup_name_resolves_stored_alias_to_canonical_concept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        apply_answer(conn, user_id, mitosis, division, "same", SURE, "q", MODEL, PROMPT)

        found = lookup_name(conn, user_id, norm("Cell division"))

    assert found == mitosis


def test_lookup_name_returns_none_for_unknown_or_empty_name(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        _concept(conn, "Mitosis", user_id)

        unknown = lookup_name(conn, user_id, norm("Photosynthesis"))
        empty = lookup_name(conn, user_id, "")

    assert unknown is None
    assert empty is None


def test_same_concept_pair_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)

        with pytest.raises(ValueError, match="cannot be matched with itself"):
            apply_answer(conn, user_id, mitosis, mitosis, "related", SURE, "q", MODEL, PROMPT)


def test_unknown_answer_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)

        with pytest.raises(ValueError, match="is not one of"):
            apply_answer(conn, user_id, mitosis, division, "maybe", SURE, "q", MODEL, PROMPT)


def _snapshot(conn: psycopg.Connection[Any]) -> dict[str, list[tuple[Any, ...]]]:
    return {
        "concepts": _rows(conn, "SELECT id FROM concepts ORDER BY id"),
        "edges": _rows(
            conn, "SELECT from_concept_id, to_concept_id, kind, status FROM kg_edges ORDER BY id"
        ),
        "merges": _rows(
            conn,
            "SELECT user_id, canonical_id, merged_id, undone_at IS NULL FROM concept_merges "
            "ORDER BY id",
        ),
        "questions": _rows(
            conn,
            "SELECT from_concept_id, to_concept_id, answer, state FROM kg_match_questions ORDER BY id",
        ),
        "aliases": _rows(conn, "SELECT concept_id, alias FROM concept_aliases ORDER BY id"),
    }


def _simulated_rescan(conn: psycopg.Connection[Any], user_id: int) -> list[int | None]:
    """Scan the same names again, as a second pass over the same page would.

    Each name is looked up first, as a rescan does, then upserted. Returns the lookup results.
    """
    resolved: list[int | None] = []
    for name in ("Mitosis", "Cell division", "Cells"):
        resolved.append(lookup_name(conn, user_id, norm(name)))
        _concept(conn, name, user_id)
    return resolved


def test_applying_twice_and_rescanning_changes_nothing_after_first_run(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        cells = _concept(conn, "Cells", user_id)
        answers = [
            (mitosis, division, "same", SURE),
            (mitosis, cells, "part_of", SURE),
            (division, cells, "related", UNSURE),
        ]
        for a_id, b_id, answer, confidence in answers:
            apply_answer(conn, user_id, a_id, b_id, answer, confidence, "q", MODEL, PROMPT)
        first_resolved = _simulated_rescan(conn, user_id)
        first = _snapshot(conn)

        for a_id, b_id, answer, confidence in answers:
            apply_answer(conn, user_id, a_id, b_id, answer, confidence, "q", MODEL, PROMPT)
        second_resolved = _simulated_rescan(conn, user_id)
        second = _snapshot(conn)

    expected = [mitosis, mitosis, cells]
    assert first_resolved == expected
    assert second_resolved == expected
    assert second == first


def test_apply_and_decide_leave_points_and_sources_untouched(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", user_id)
        division = _concept(conn, "Cell division", user_id)
        cells = _concept(conn, "Cells", user_id)
        point = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, claim_source, "
            "owner_user_id, identity_key) "
            "VALUES (%s, 'What is mitosis?', 'Cell division.', 'core', 'recall', 'according to page-1', "
            "%s, 'point-key-1') RETURNING id",
            (mitosis, user_id),
        ).fetchone()
        assert point is not None
        conn.execute(
            "INSERT INTO kg_point_sources (point_id, source_id, quote) VALUES (%s, %s, 'a quote')",
            (int(point[0]), source_id),
        )
        tables = (
            "SELECT * FROM kg_points ORDER BY id",
            "SELECT * FROM kg_point_sources ORDER BY point_id, source_id",
            "SELECT * FROM kg_sources ORDER BY id",
        )
        before = [_rows(conn, sql) for sql in tables]

        apply_answer(conn, user_id, mitosis, division, "same", SURE, "q", MODEL, PROMPT)
        apply_answer(conn, user_id, mitosis, cells, "part_of", SURE, "q", MODEL, PROMPT)
        apply_answer(conn, user_id, cells, division, "related", UNSURE, "q", MODEL, PROMPT)
        question_id = _rows(conn, "SELECT id FROM kg_match_questions")[0][0]
        accept_question(conn, user_id, question_id)
        after = [_rows(conn, sql) for sql in tables]

    assert after == before


def test_merge_alias_of_private_concept_is_private_to_the_merging_user(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        _, user_a = _setup(conn)
        user_b = create_user(conn, "other-user")
        shared_topic = ensure_topic_path(conn, ["Biology"])
        shared = ensure_concept(conn, "Cell division", shared_topic, MODEL, PROMPT, None)
        private = returned_id(
            conn.execute(
                "INSERT INTO concepts (topic_id, label, owner_user_id) VALUES (%s, %s, %s) "
                "RETURNING id",
                (shared_topic, "Mitosis", user_a),
            ).fetchone()
        )

        apply_answer(conn, user_a, shared, private, "same", SURE, "q", MODEL, PROMPT)

        owners = _rows(
            conn,
            "SELECT owner_user_id FROM concept_aliases WHERE concept_id = %s AND alias = %s",
            (shared, "Mitosis"),
        )
        seen_by_a = lookup_name(conn, user_a, norm("Mitosis"))
        seen_by_b = lookup_name(conn, user_b, norm("Mitosis"))

    assert owners == [(user_a,)]
    assert seen_by_a == shared
    assert seen_by_b is None
