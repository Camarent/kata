"""The one learning record: evidence, marks, clear and lower questions, against a real migrated Postgres."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.storage.concept_merges import record_merge, undo_merge
from kata_core.storage.concepts import create_concept
from kata_core.storage.learning_record import (
    Evidence,
    Recorded,
    clear_mark,
    record_evidence,
    record_mark,
)
from kata_core.storage.lower_questions import (
    LowerQuestionClosedError,
    open_questions,
    settle_lower_question,
)
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.storage.users import delete_user
from support.scratch_db import ScratchDatabase


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _concept(conn: psycopg.Connection[Any], label: str) -> int:
    topic = ensure_topic(conn, ensure_category(conn, "learning-record-tests"), "networking")
    return create_concept(conn, topic, label)


def _known(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> tuple[Any, ...] | None:
    return conn.execute(
        "SELECT state, confidence, source, evidence, updated_at FROM study_known "
        "WHERE user_id = %s AND concept_id = %s",
        (user_id, concept_id),
    ).fetchone()


def _history(conn: psycopg.Connection[Any], user_id: int) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT kind, outcome, from_state, to_state, from_confidence, to_confidence, attempt_id "
        "FROM study_known_history WHERE user_id = %s ORDER BY id",
        (user_id,),
    ).fetchall()


def _questions(conn: psycopg.Connection[Any], user_id: int) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT id, history_id, status FROM study_lower_questions WHERE user_id = %s ORDER BY id",
        (user_id,),
    ).fetchall()


def _seed_known(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> None:
    record_evidence(
        conn,
        user_id,
        concept_id,
        Evidence(kind="study_quiz", outcome="correct", state="known", confidence="built"),
    )


def test_evidence_raises_state_confidence_and_source(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    record_evidence(
        conn, alice, concept, Evidence(kind="study_quiz", outcome="partial", state="learning")
    )
    record_evidence(
        conn,
        alice,
        concept,
        Evidence(kind="exam", outcome="correct", state="known", confidence="built"),
    )
    row = _known(conn, alice, concept)
    assert row is not None
    assert (row[0], row[1], row[2]) == ("known", "built", "evidence")


def test_evidence_lower_state_is_ignored(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    record_evidence(
        conn, alice, concept, Evidence(kind="study_quiz", outcome="wrong", state="learning")
    )
    row = _known(conn, alice, concept)
    assert row is not None
    assert row[0] == "known"


def test_evidence_equal_state_keeps_user_source(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    record_mark(conn, alice, concept, "known")
    recorded = record_evidence(
        conn, alice, concept, Evidence(kind="study_quiz", outcome="correct", state="known")
    )
    row = _known(conn, alice, concept)
    assert row is not None
    assert row[2] == "user"
    assert recorded.changed is False


def test_every_evidence_call_writes_one_history_row(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    record_evidence(conn, alice, concept, Evidence(kind="study_quiz", outcome="correct"))
    record_evidence(
        conn,
        alice,
        concept,
        Evidence(kind="course", outcome="correct", state="learning", attempt_id=None),
    )
    assert [row[0] for row in _history(conn, alice)] == ["study_quiz", "course"]


def test_history_from_and_to_are_null_when_nothing_changed(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    record_evidence(conn, alice, concept, Evidence(kind="study_quiz", outcome="skipped"))
    assert _history(conn, alice) == [("study_quiz", "skipped", None, None, None, None, None)]


def test_evidence_without_state_and_no_row_writes_no_known_row(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    record_evidence(conn, alice, concept, Evidence(kind="study_quiz", outcome="wrong"))
    assert _known(conn, alice, concept) is None
    assert len(_history(conn, alice)) == 1


def test_asks_lower_on_known_keeps_state_and_opens_question(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    before = _known(conn, alice, concept)
    recorded = record_evidence(
        conn,
        alice,
        concept,
        Evidence(
            kind="cold_test",
            outcome="wrong",
            state="learning",
            asks_lower=True,
        ),
    )
    after = _known(conn, alice, concept)
    assert after is not None and before is not None
    assert (
        (after[0], after[1], after[2])
        == (before[0], before[1], before[2])
        == (
            "known",
            "built",
            "evidence",
        )
    )
    questions = _questions(conn, alice)
    assert len(questions) == 1
    assert questions[0][2] == "open"
    assert recorded.question_id == questions[0][0]
    last_history = conn.execute(
        "SELECT id FROM study_known_history WHERE user_id = %s ORDER BY id DESC LIMIT 1",
        (alice,),
    ).fetchone()
    assert last_history is not None
    assert questions[0][1] == last_history[0]


def test_second_failure_while_question_open_reuses_it(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    first = record_evidence(
        conn, alice, concept, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    )
    second = record_evidence(
        conn, alice, concept, Evidence(kind="explain_back", outcome="wrong", asks_lower=True)
    )
    assert first.question_id is not None
    assert second.question_id == first.question_id
    assert len(_questions(conn, alice)) == 1
    assert len(_history(conn, alice)) == 3


def test_may_lower_lowers_trainer_learning_to_new(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    record_evidence(
        conn,
        alice,
        concept,
        Evidence(kind="source_quiz", outcome="correct", state="learning", source="trainer"),
    )
    record_evidence(
        conn, alice, concept, Evidence(kind="study_quiz", outcome="wrong", may_lower=True)
    )
    row = _known(conn, alice, concept)
    assert row is not None
    assert row[0] == "new"


def test_may_lower_never_lowers_known(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    record_evidence(
        conn, alice, concept, Evidence(kind="study_quiz", outcome="wrong", may_lower=True)
    )
    row = _known(conn, alice, concept)
    assert row is not None
    assert row[0] == "known"


def test_may_lower_checks_stored_source_not_the_raised_row(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    record_evidence(
        conn, alice, concept, Evidence(kind="study_quiz", outcome="correct", state="new")
    )
    record_evidence(
        conn,
        alice,
        concept,
        Evidence(
            kind="source_quiz",
            outcome="correct",
            state="learning",
            source="trainer",
            may_lower=True,
        ),
    )
    row = _known(conn, alice, concept)
    assert row is not None
    assert row[0] == "learning"


def test_may_lower_ignores_learning_not_set_by_trainer(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    record_evidence(
        conn, alice, concept, Evidence(kind="study_quiz", outcome="correct", state="learning")
    )
    record_evidence(
        conn, alice, concept, Evidence(kind="study_quiz", outcome="wrong", may_lower=True)
    )
    row = _known(conn, alice, concept)
    assert row is not None
    assert row[0] == "learning"


def test_record_mark_sets_state_down_with_user_source_and_note(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    recorded = record_mark(conn, alice, concept, "learning", note="I forgot the ACK step")
    row = _known(conn, alice, concept)
    assert row is not None
    assert (row[0], row[2], row[3]) == ("learning", "user", "I forgot the ACK step")
    assert recorded.state == "learning"
    assert recorded.changed is True


def test_mark_settles_open_question_as_kept_when_known(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    record_evidence(
        conn, alice, concept, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    )
    recorded = record_mark(conn, alice, concept, "known")
    assert recorded.question_id is not None
    assert [q[2] for q in _questions(conn, alice)] == ["kept"]


def test_mark_settles_open_question_as_lowered_when_not_known(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    record_evidence(
        conn, alice, concept, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    )
    record_mark(conn, alice, concept, "learning")
    assert [q[2] for q in _questions(conn, alice)] == ["lowered"]


def test_clear_mark_removes_row_keeps_history_and_closes_question(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    record_evidence(
        conn, alice, concept, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    )
    assert clear_mark(conn, alice, concept) is True
    assert _known(conn, alice, concept) is None
    kinds = [row[0:2] for row in _history(conn, alice)]
    assert kinds[-1] == ("mark", "cleared")
    assert [q[2] for q in _questions(conn, alice)] == ["closed"]


def test_clear_mark_without_row_returns_false_and_writes_nothing(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    assert clear_mark(conn, alice, concept) is False
    assert _history(conn, alice) == []


def test_updated_at_moves_only_on_state_change_or_mark(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    conn.execute(
        "UPDATE study_known SET updated_at = now() - interval '1 day' WHERE user_id = %s",
        (alice,),
    )
    stale = _known(conn, alice, concept)
    assert stale is not None
    record_evidence(
        conn, alice, concept, Evidence(kind="study_quiz", outcome="wrong", state="learning")
    )
    unchanged = _known(conn, alice, concept)
    assert unchanged is not None
    assert unchanged[4] == stale[4]
    record_mark(conn, alice, concept, "known")
    marked = _known(conn, alice, concept)
    assert marked is not None
    assert marked[4] > stale[4]


@pytest.mark.parametrize(
    "evidence",
    [
        pytest.param(Evidence(kind="guess", outcome="correct"), id="unknown-kind"),
        pytest.param(Evidence(kind="study_quiz", outcome="maybe"), id="unknown-outcome"),
        pytest.param(
            Evidence(kind="study_quiz", outcome="correct", state="mastered"), id="unknown-state"
        ),
        pytest.param(
            Evidence(kind="study_quiz", outcome="correct", source="guess"), id="unknown-source"
        ),
    ],
)
def test_unknown_value_raises_and_writes_nothing(
    conn: psycopg.Connection[Any], evidence: Evidence
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    with pytest.raises(ValueError):
        record_evidence(conn, alice, concept, evidence)
    assert _history(conn, alice) == []
    assert _known(conn, alice, concept) is None


def test_rows_of_another_user_are_never_read_or_changed(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    record_evidence(
        conn, bob, concept, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    )
    assert _known(conn, bob, concept) is None
    assert _questions(conn, alice) == []
    assert clear_mark(conn, bob, concept) is False
    row = _known(conn, alice, concept)
    assert row is not None
    assert row[0] == "known"


def test_failed_write_inside_outer_transaction_leaves_no_row(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    with conn.transaction():
        with pytest.raises(psycopg.errors.CheckViolation):
            record_evidence(
                conn,
                alice,
                concept,
                Evidence(kind="study_quiz", outcome="correct", state="learning", basis="bogus"),
            )
    assert _known(conn, alice, concept) is None
    assert _history(conn, alice) == []


def test_write_lands_on_canonical_concept_of_a_merge(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = ensure_topic(conn, ensure_category(conn, "learning-record-tests"), "networking")
    canonical = create_concept(conn, topic, "Three-way handshake")
    merged = create_concept(conn, topic, "TCP handshake")
    record_merge(conn, alice, canonical, merged, 0.9)
    record_evidence(
        conn, alice, merged, Evidence(kind="study_quiz", outcome="correct", state="learning")
    )
    assert _known(conn, alice, merged) is None
    row = _known(conn, alice, canonical)
    assert row is not None
    assert row[0] == "learning"


def _shown(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> tuple[Any, ...] | None:
    """The row concept_state shows for `concept_id`: what the user sees."""
    return conn.execute(
        "SELECT state, confidence, source FROM concept_state WHERE user_id = %s AND concept_id = %s",
        (user_id, concept_id),
    ).fetchone()


def _cleared_concepts(conn: psycopg.Connection[Any], user_id: int) -> list[int]:
    rows = conn.execute(
        "SELECT concept_id FROM study_known_history WHERE user_id = %s AND outcome = 'cleared'",
        (user_id,),
    ).fetchall()
    return sorted(int(row[0]) for row in rows)


def test_wrong_answer_on_merged_known_group_opens_one_question(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, merged)
    record_merge(conn, alice, canonical, merged, 0.9)
    recorded = record_evidence(
        conn,
        alice,
        merged,
        Evidence(kind="cold_test", outcome="wrong", state="learning", asks_lower=True),
    )
    assert recorded.state == "known"
    assert recorded.question_id is not None
    assert [question[2] for question in _questions(conn, alice)] == ["open"]


def test_mark_history_from_state_is_the_group_state(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, merged)
    record_merge(conn, alice, canonical, merged, 0.9)
    record_evidence(
        conn, alice, merged, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    )
    record_mark(conn, alice, canonical, "learning")
    last = _history(conn, alice)[-1]
    assert (last[0], last[2], last[3]) == ("mark", "known", "learning")
    assert [question[2] for question in _questions(conn, alice)] == ["lowered"]


def _assert_shown(
    conn: psycopg.Connection[Any], user_id: int, recorded: Recorded, *concepts: int
) -> None:
    """After a write: each concept must show, in concept_state, the state the write returned."""
    assert recorded.state is not None
    for concept in concepts:
        shown = _shown(conn, user_id, concept)
        assert shown is not None, f"concept {concept} shows no row"
        assert shown[0] == recorded.state, (
            f"concept {concept} shows {shown[0]}, write said {recorded.state}"
        )


def test_learning_evidence_keeps_user_source_when_a_merged_known_row_outranks_it(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, merged)
    record_merge(conn, alice, canonical, merged, 0.9)
    record_mark(conn, alice, canonical, "new")
    conn.execute(
        "UPDATE study_known SET state = 'known' WHERE user_id = %s AND concept_id = %s",
        (alice, merged),
    )
    recorded = record_evidence(
        conn,
        alice,
        canonical,
        Evidence(kind="source_quiz", outcome="correct", state="learning"),
    )
    assert recorded.state == "learning"
    _assert_shown(conn, alice, recorded, canonical, merged)
    row = _known(conn, alice, canonical)
    assert row is not None
    assert row[2] == "user"


def test_mark_new_sets_every_row_of_the_merge_group(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, merged)
    record_merge(conn, alice, canonical, merged, 0.9)
    recorded = record_mark(conn, alice, canonical, "new")
    assert recorded.state == "new"
    _assert_shown(conn, alice, recorded, canonical, merged)
    merged_row = _known(conn, alice, merged)
    assert merged_row is not None
    assert merged_row[0] == "new"


def test_trainer_new_lowers_a_merged_evidence_learning_row(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    record_evidence(
        conn,
        alice,
        canonical,
        Evidence(kind="calibration", outcome="correct", state="learning", source="trainer"),
    )
    record_evidence(
        conn, alice, merged, Evidence(kind="study_quiz", outcome="correct", state="learning")
    )
    record_merge(conn, alice, canonical, merged, 0.9)
    recorded = record_evidence(
        conn,
        alice,
        canonical,
        Evidence(
            kind="calibration",
            outcome="wrong",
            state="new",
            source="trainer",
            may_lower=True,
        ),
    )
    assert recorded.state == "new"
    _assert_shown(conn, alice, recorded, canonical, merged)


def test_trainer_new_keeps_a_user_learning_row_of_the_group(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    record_evidence(
        conn,
        alice,
        canonical,
        Evidence(kind="calibration", outcome="correct", state="learning", source="trainer"),
    )
    record_mark(conn, alice, merged, "learning")
    record_merge(conn, alice, canonical, merged, 0.9)
    recorded = record_evidence(
        conn,
        alice,
        canonical,
        Evidence(
            kind="calibration",
            outcome="wrong",
            state="new",
            source="trainer",
            may_lower=True,
        ),
    )
    assert recorded.state == "learning"
    _assert_shown(conn, alice, recorded, canonical, merged)
    merged_row = _known(conn, alice, merged)
    assert merged_row is not None
    assert (merged_row[0], merged_row[2]) == ("learning", "user")


def test_clear_mark_of_group_with_row_only_on_merged_concept(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, merged)
    record_merge(conn, alice, canonical, merged, 0.9)
    record_evidence(
        conn, alice, merged, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    )
    assert clear_mark(conn, alice, canonical) is True
    assert _cleared_concepts(conn, alice) == [merged]
    assert [question[2] for question in _questions(conn, alice)] == ["closed"]
    assert _shown(conn, alice, canonical) is None
    assert _shown(conn, alice, merged) is None


def test_clear_mark_of_group_with_rows_on_both_concepts(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, canonical)
    _seed_known(conn, alice, merged)
    record_merge(conn, alice, canonical, merged, 0.9)
    assert clear_mark(conn, alice, merged) is True
    assert _cleared_concepts(conn, alice) == sorted([canonical, merged])
    assert conn.execute(
        "SELECT count(*) FROM study_known WHERE user_id = %s", (alice,)
    ).fetchone() == (0,)


@pytest.mark.parametrize(
    ("lower", "shown"),
    [pytest.param(True, "learning", id="lower"), pytest.param(False, "known", id="keep")],
)
def test_settle_after_merge_resolves_the_canonical_group(
    conn: psycopg.Connection[Any], lower: bool, shown: str
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, merged)
    question = record_evidence(
        conn, alice, merged, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    ).question_id
    record_merge(conn, alice, canonical, merged, 0.9)
    assert question is not None
    settle_lower_question(conn, alice, question, lower=lower)
    row = _shown(conn, alice, canonical)
    assert row is not None and row[0] == shown
    row = _shown(conn, alice, merged)
    assert row is not None and row[0] == shown


def test_one_group_reuses_the_open_question_of_a_merged_concept(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, merged)
    first = record_evidence(
        conn, alice, merged, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    ).question_id
    record_merge(conn, alice, canonical, merged, 0.9)
    second = record_evidence(
        conn, alice, canonical, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    ).question_id
    assert first is not None
    assert second == first
    assert [question[2] for question in _questions(conn, alice)] == ["open"]


def test_may_lower_leaves_no_trainer_learning_row_that_shows_learning(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "Three-way handshake")
    merged = _concept(conn, "TCP handshake")
    record_evidence(
        conn,
        alice,
        merged,
        Evidence(kind="course", outcome="set", state="learning", source="trainer"),
    )
    record_merge(conn, alice, canonical, merged, 0.9)
    record_evidence(
        conn,
        alice,
        canonical,
        Evidence(kind="course", outcome="wrong", state="learning", may_lower=True),
    )
    for concept in (canonical, merged):
        row = _shown(conn, alice, concept)
        assert row is not None and row[0] == "new"


def test_mark_of_held_state_keeps_built_confidence(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    record_mark(conn, alice, concept, "known")
    row = _known(conn, alice, concept)
    assert row is not None and row[1] == "built"


def test_mark_of_other_state_sets_confirmed_confidence(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    record_mark(conn, alice, concept, "learning")
    row = _known(conn, alice, concept)
    assert row is not None and row[0:2] == ("learning", "confirmed")


def test_delete_user_clears_its_learning_record(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    concept = _concept(conn, "TCP handshake")
    _seed_known(conn, alice, concept)
    _seed_known(conn, bob, concept)
    record_evidence(
        conn, alice, concept, Evidence(kind="cold_test", outcome="wrong", asks_lower=True)
    )
    assert delete_user(conn, alice) is True
    assert _known(conn, alice, concept) is None
    assert _history(conn, alice) == []
    assert _questions(conn, alice) == []
    assert _known(conn, bob, concept) is not None


def _ask_lower(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> int:
    """Record a failed answer that asks to lower a Known concept. Return the open question id."""
    recorded = record_evidence(
        conn, user_id, concept_id, Evidence(kind="study_quiz", outcome="wrong", asks_lower=True)
    )
    assert recorded.question_id is not None
    return recorded.question_id


def _question_closed(conn: psycopg.Connection[Any], question_id: int) -> bool:
    """Whether the lower question is stored as closed with its answered_at set."""
    row = conn.execute(
        "SELECT status = 'closed' AND answered_at IS NOT NULL FROM study_lower_questions "
        "WHERE id = %s",
        (question_id,),
    ).fetchone()
    assert row is not None
    return bool(row[0])


@pytest.mark.parametrize("canonical_state", [None, "learning"], ids=["no-row", "learning-row"])
def test_undo_merge_closes_question_of_concept_no_longer_known(
    conn: psycopg.Connection[Any], canonical_state: str | None
) -> None:
    alice = _user(conn, "alice")
    canonical = _concept(conn, "IP address")
    merged = _concept(conn, "IPv4 address")
    _seed_known(conn, alice, merged)
    merge_id = record_merge(conn, alice, canonical, merged, 0.95)
    question = _ask_lower(conn, alice, canonical)
    if canonical_state is not None:
        record_evidence(
            conn,
            alice,
            canonical,
            Evidence(kind="study_quiz", outcome="correct", state=canonical_state),
        )

    undo_merge(conn, alice, merge_id)

    assert _question_closed(conn, question)
    assert open_questions(conn, alice) == []
    for lower in (True, False):
        with pytest.raises(LowerQuestionClosedError):
            settle_lower_question(conn, alice, question, lower=lower)


def test_open_questions_omits_question_of_concept_no_longer_known(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "IP address")
    _seed_known(conn, alice, concept)
    _ask_lower(conn, alice, concept)
    conn.execute("UPDATE study_known SET state = 'learning' WHERE user_id = %s", (alice,))

    assert open_questions(conn, alice) == []


@pytest.mark.parametrize("lower", [True, False], ids=["lower", "keep"])
def test_settle_question_of_concept_without_state_raises_closed(
    conn: psycopg.Connection[Any], lower: bool
) -> None:
    alice = _user(conn, "alice")
    concept = _concept(conn, "IP address")
    _seed_known(conn, alice, concept)
    question = _ask_lower(conn, alice, concept)
    conn.execute("DELETE FROM study_known WHERE user_id = %s", (alice,))

    with pytest.raises(LowerQuestionClosedError):
        settle_lower_question(conn, alice, question, lower=lower)
