"""Progress documents against a real migrated Postgres: CAS, evidence by counter rise, bounded step."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any, cast

import psycopg
import pytest
from kata_core.knowledge.store import get_mastery, set_mastery
from kata_core.storage.concepts import create_concept, set_concept_mark
from kata_core.storage.concept_merges import record_merge
from kata_core.storage.learning_record import Evidence, record_evidence
from kata_core.storage.lower_questions import answer_question
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.trainer.progress import (
    RevisionConflict,
    SaveResult,
    get_progress,
    save_delta,
    save_progress,
)
from kata_core.trainer.store import add_item_map, create_course
from support.scratch_db import ScratchDatabase

AT = datetime(2030, 1, 1, tzinfo=UTC)
BASES = {"known": 0.9, "learning": 0.5, "new": 0.1}
RULES: dict[str, Any] = {
    "step": 0.1,
    "max_step": 0.3,
    "known": 0.8,
    "learning": 0.4,
    "hold": 2,
    "bases": BASES,
}


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _setup(conn: psycopg.Connection[Any]) -> tuple[int, int, int]:
    row = conn.execute("INSERT INTO users (name) VALUES ('u') RETURNING id").fetchone()
    assert row is not None
    user = int(row[0])
    category = ensure_category(conn, "progress-tests")
    topic = ensure_topic(conn, category, "topic", owner_user_id=None)
    concept = create_concept(conn, topic, "c", None)
    course = create_course(conn, user, "course", [concept])
    add_item_map(conn, user, course.id, {"i1": concept})
    return user, course.id, concept


def _doc(**items: tuple[int, int]) -> dict[str, Any]:
    return {"items": {key: {"ok": ok, "bad": bad, "stage": 0} for key, (ok, bad) in items.items()}}


def _save(
    conn: psycopg.Connection[Any], user: int, course: int, rev: int, doc: dict[str, Any]
) -> SaveResult:
    return save_progress(conn, user, course, rev, doc, at=AT, **RULES)


def _evidence(conn: psycopg.Connection[Any], course: int) -> int:
    row = conn.execute(
        "SELECT count(*) FROM trainer_evidence WHERE course_id = %s", (course,)
    ).fetchone()
    assert row is not None
    return int(row[0])


def test_first_save_then_cas_and_conflict(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    assert get_progress(conn, user, course) == (0, None)
    assert _save(conn, user, course, 0, _doc(i1=(1, 0))).revision == 1
    assert _save(conn, user, course, 1, _doc(i1=(2, 0))).revision == 2
    with pytest.raises(RevisionConflict) as err:
        _save(conn, user, course, 1, _doc(i1=(9, 0)))
    assert err.value.revision == 2
    assert err.value.doc == _doc(i1=(2, 0))
    with pytest.raises(RevisionConflict):
        _save(conn, user, course, 0, _doc())


def test_conflict_writes_no_evidence(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    with pytest.raises(RevisionConflict):
        _save(conn, user, course, 0, _doc(i1=(5, 0)))
    assert _evidence(conn, course) == 1


def test_repeat_save_adds_no_evidence(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    first = _save(conn, user, course, 0, _doc(i1=(1, 0)))
    again = _save(conn, user, course, first.revision, _doc(i1=(1, 0)))
    assert (first.evidence_written, again.evidence_written) == (1, 0)
    assert _evidence(conn, course) == 1
    stored = get_mastery(conn, user, concept)
    assert stored is not None
    assert stored.score == pytest.approx(0.2)


def test_replayed_counters_add_no_evidence(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    _save(conn, user, course, 1, _doc(i1=(0, 0)))
    replay = _save(conn, user, course, 2, _doc(i1=(1, 0)))
    assert replay.evidence_written == 0
    assert _evidence(conn, course) == 1


def test_reset_writes_nothing(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    _save(conn, user, course, 0, _doc(i1=(3, 0)))
    before = get_mastery(conn, user, concept)
    result = _save(conn, user, course, 1, _doc(i1=(1, 0)))
    assert result.evidence_written == 0
    assert _evidence(conn, course) == 1
    assert get_mastery(conn, user, concept) == before


def test_unmapped_item_skipped(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    result = _save(conn, user, course, 0, _doc(i1=(1, 0), ghost=(2, 0)))
    assert (result.evidence_written, result.skipped_items) == (1, 1)


def test_step_is_bounded(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    _save(conn, user, course, 0, _doc(i1=(50, 0)))
    stored = get_mastery(conn, user, concept)
    assert stored is not None
    assert stored.score == pytest.approx(0.1 + 0.3)


def test_foreign_course_not_found(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    with pytest.raises(LookupError):
        _save(conn, user + 1, course, 0, _doc())


def test_save_without_evidence_stores_doc(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    result = save_progress(
        conn, user, course, 0, _doc(i1=(4, 1)), write_evidence=False, at=AT, **RULES
    )
    assert (result.revision, result.evidence_written, result.skipped_items) == (1, 0, 0)
    assert get_progress(conn, user, course) == (1, _doc(i1=(4, 1)))
    assert _evidence(conn, course) == 0
    assert get_mastery(conn, user, concept) is None


def _delta_save(
    conn: psycopg.Connection[Any], user: int, course: int, rev: int, delta: dict[str, Any]
) -> SaveResult:
    return save_delta(conn, user, course, rev, delta, at=AT, **RULES)


def test_delta_merges_and_writes_only_its_items(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    big = _doc(**{f"k{n}": (1, 0) for n in range(2000)})
    assert (
        save_progress(conn, user, course, 0, big, write_evidence=False, at=AT, **RULES).revision
        == 1
    )
    assert _evidence(conn, course) == 0
    add_item_map(conn, user, course, {f"k{n}": concept for n in range(2000)})
    touched = _doc(k0=(2, 0), k1=(1, 3), k2=(0, 0))
    result = _delta_save(conn, user, course, 1, touched)
    assert (result.revision, result.evidence_written, result.skipped_items) == (2, 2, 0)
    assert _evidence(conn, course) == 2
    _, stored = get_progress(conn, user, course)
    assert stored is not None
    assert len(stored["items"]) == 2000
    assert stored["items"]["k0"] == touched["items"]["k0"]
    assert stored["items"]["k1"] == touched["items"]["k1"]
    assert stored["items"]["k2"] == touched["items"]["k2"]
    assert all(stored["items"][f"k{n}"] == {"ok": 1, "bad": 0, "stage": 0} for n in range(3, 2000))


def test_delta_keeps_records_and_keys_verbatim(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    stored_doc: dict[str, Any] = {
        "items": {"i1": {"ok": 1, "bad": 0, "s": 2, "resetAt": 1700000000.5}},
        "stats": {"streak": 3, "xp": 120},
        "settings": {"theme": "dark", "pace": 1.5},
        "intros": ["a", "b"],
        "exams": [{"id": "e1", "score": 0.75}],
        "examDraft": {"answers": [1, None, 2]},
        "migrated": True,
    }
    assert (
        save_progress(
            conn, user, course, 0, stored_doc, write_evidence=False, at=AT, **RULES
        ).revision
        == 1
    )
    assert get_progress(conn, user, course) == (1, stored_doc)
    _delta_save(conn, user, course, 1, {"items": {"i2": {"ok": 0, "bad": 0, "s": 1}}})
    _, doc = get_progress(conn, user, course)
    assert doc is not None
    assert doc["items"]["i1"] == stored_doc["items"]["i1"]
    assert doc["items"]["i2"] == {"ok": 0, "bad": 0, "s": 1}
    for key in ("stats", "settings", "intros", "exams", "examDraft", "migrated"):
        assert doc[key] == stored_doc[key]


def test_delta_top_level_key_replaces_and_absent_key_is_kept(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    save_progress(
        conn,
        user,
        course,
        0,
        {"items": {}, "settings": {"pace": 1}},
        write_evidence=False,
        at=AT,
        **RULES,
    )
    _delta_save(conn, user, course, 1, {"settings": {"pace": 2}})
    _, doc = get_progress(conn, user, course)
    assert doc == {"items": {}, "settings": {"pace": 2}}


def test_delta_stale_revision_conflicts(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    _save(conn, user, course, 1, _doc(i1=(2, 0)))
    with pytest.raises(RevisionConflict) as err:
        _delta_save(conn, user, course, 1, _doc(i1=(9, 0)))
    assert err.value.revision == 2
    assert err.value.doc == _doc(i1=(2, 0))
    assert _evidence(conn, course) == 2


def test_delta_without_stored_doc_conflicts(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    with pytest.raises(RevisionConflict) as err:
        _delta_save(conn, user, course, 0, _doc(i1=(1, 0)))
    assert (err.value.revision, err.value.doc) == (0, None)
    assert get_progress(conn, user, course) == (0, None)


def _verdicts(conn: psycopg.Connection[Any], user: int) -> list[str]:
    rows = conn.execute(
        "SELECT verdict FROM study_attempts WHERE user_id = %s ORDER BY id", (user,)
    ).fetchall()
    return [str(row[0]) for row in rows]


def _known_row(conn: psycopg.Connection[Any], user: int, concept: int) -> tuple[str, str]:
    row = conn.execute(
        "SELECT state, source FROM study_known WHERE user_id = %s AND concept_id = %s",
        (user, concept),
    ).fetchone()
    assert row is not None
    return (str(row[0]), str(row[1]))


def _seed_row(
    conn: psycopg.Connection[Any], user: int, concept: int, state: str, source: str
) -> None:
    """Write the learning row of `concept` through the record, as a prior write would have."""
    record_evidence(
        conn, user, concept, Evidence(kind="course", outcome="correct", state=state, source=source)
    )


def _lower_questions(conn: psycopg.Connection[Any], user: int) -> int:
    row = conn.execute(
        "SELECT count(*) FROM study_lower_questions WHERE user_id = %s", (user,)
    ).fetchone()
    assert row is not None
    return int(row[0])


def test_each_rose_item_records_one_course_answer(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    rows = conn.execute(
        "SELECT mode, qtype, grader, asked, answer FROM study_attempts WHERE user_id = %s",
        (user,),
    ).fetchall()
    assert rows == [("course", "course_item", "check", "course: item i1", "right 1, wrong 0")]


def test_item_verdict_is_correct_wrong_or_partial(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    rev = _save(conn, user, course, 0, _doc(i1=(1, 0))).revision
    rev = _save(conn, user, course, rev, _doc(i1=(2, 1))).revision
    _save(conn, user, course, rev, _doc(i1=(2, 2)))
    assert _verdicts(conn, user) == ["correct", "partial", "wrong"]


def test_raised_state_is_written_with_trainer_source(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    set_mastery(conn, user, concept, 0.35, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    assert _known_row(conn, user, concept) == ("learning", "trainer")


def test_wrong_item_below_known_opens_lower_question_for_trainer_row(
    conn: psycopg.Connection[Any],
) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "known", "trainer")
    set_mastery(conn, user, concept, 0.85, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(0, 1)))
    assert _known_row(conn, user, concept) == ("known", "trainer")
    assert _lower_questions(conn, user) == 1


def test_single_wrong_item_still_known_opens_no_question(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "known", "trainer")
    set_mastery(conn, user, concept, 0.95, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(0, 1)))
    assert _known_row(conn, user, concept) == ("known", "trainer")
    assert _lower_questions(conn, user) == 0


def test_person_mark_opens_lower_question_only_after_hold(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    set_concept_mark(conn, user, concept, "known", "I know this")
    _seed_row(conn, user, concept, "known", "user")
    rev = _save(conn, user, course, 0, _doc(i1=(0, 2))).revision
    assert _lower_questions(conn, user) == 0
    _save(conn, user, course, rev, _doc(i1=(0, 4)))
    assert _lower_questions(conn, user) == 1


def test_keep_answer_resets_contrary_count(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "known", "trainer")
    set_mastery(conn, user, concept, 0.85, 1, AT)
    opened = record_evidence(
        conn, user, concept, Evidence(kind="course", outcome="wrong", asks_lower=True)
    )
    assert opened.question_id is not None
    answer_question(conn, user, opened.question_id, lower=False)
    stored = get_mastery(conn, user, concept)
    assert stored is not None
    assert stored.contrary_rows == 0
    assert _known_row(conn, user, concept) == ("known", "user")


def test_course_lowers_trainer_learning_to_new(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "learning", "trainer")
    set_mastery(conn, user, concept, 0.0, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    assert _known_row(conn, user, concept) == ("new", "trainer")


def test_course_keeps_trainer_learning_while_the_result_is_learning(
    conn: psycopg.Connection[Any],
) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "learning", "trainer")
    set_mastery(conn, user, concept, 0.6, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(0, 1)))
    assert _known_row(conn, user, concept) == ("learning", "trainer")


def test_course_never_lowers_evidence_learning(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "learning", "evidence")
    set_mastery(conn, user, concept, 0.0, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    assert _known_row(conn, user, concept) == ("learning", "evidence")


def test_repeat_save_records_no_second_answer(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    rev = _save(conn, user, course, 0, _doc(i1=(1, 0))).revision
    _save(conn, user, course, rev, _doc(i1=(1, 0)))
    assert _verdicts(conn, user) == ["correct"]


def test_import_without_evidence_records_no_answer(conn: psycopg.Connection[Any]) -> None:
    user, course, _ = _setup(conn)
    save_progress(conn, user, course, 0, _doc(i1=(1, 0)), at=AT, write_evidence=False, **RULES)
    assert _verdicts(conn, user) == []


def test_person_mark_keeps_hold_when_a_right_answer_would_raise_it(
    conn: psycopg.Connection[Any],
) -> None:
    user, course, concept = _setup(conn)
    set_concept_mark(conn, user, concept, "new", "not yet")
    set_mastery(conn, user, concept, 0.9, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    assert _known_row(conn, user, concept) == ("new", "user")
    stored = get_mastery(conn, user, concept)
    assert stored is not None
    assert stored.contrary_rows == 1


def test_evidence_row_is_raised_like_a_trainer_row(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "learning", "evidence")
    set_mastery(conn, user, concept, 0.75, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    assert _known_row(conn, user, concept) == ("known", "trainer")


def test_correct_result_on_known_evidence_row_opens_no_question(
    conn: psycopg.Connection[Any],
) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "known", "evidence")
    set_mastery(conn, user, concept, 0.5, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    assert _known_row(conn, user, concept) == ("known", "evidence")
    assert _lower_questions(conn, user) == 0


def test_wrong_result_on_known_evidence_row_opens_lower_question(
    conn: psycopg.Connection[Any],
) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "known", "evidence")
    set_mastery(conn, user, concept, 0.85, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(0, 1)))
    assert _known_row(conn, user, concept) == ("known", "evidence")
    assert _lower_questions(conn, user) == 1


def test_partial_result_below_known_opens_lower_question_for_trainer_row(
    conn: psycopg.Connection[Any],
) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "known", "trainer")
    set_mastery(conn, user, concept, 0.85, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(1, 3)))
    assert _known_row(conn, user, concept) == ("known", "trainer")
    assert _lower_questions(conn, user) == 1


def test_new_course_result_never_lowers_known_row(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    _seed_row(conn, user, concept, "known", "trainer")
    set_mastery(conn, user, concept, 0.1, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(0, 5)))
    assert _known_row(conn, user, concept) == ("known", "trainer")


def test_keep_answer_resets_contrary_count_of_a_merged_alias(
    conn: psycopg.Connection[Any],
) -> None:
    user, course, concept = _setup(conn)
    topic_row = conn.execute("SELECT topic_id FROM concepts WHERE id = %s", (concept,)).fetchone()
    assert topic_row is not None
    alias = create_concept(conn, int(topic_row[0]), "alias", None)
    record_merge(conn, user, concept, alias, 0.9)
    add_item_map(conn, user, course, {"i2": alias})
    _seed_row(conn, user, alias, "known", "trainer")
    set_mastery(conn, user, alias, 0.85, 1, AT)
    opened = record_evidence(
        conn, user, alias, Evidence(kind="course", outcome="wrong", asks_lower=True)
    )
    assert opened.question_id is not None
    answer_question(conn, user, opened.question_id, lower=False)
    stored = get_mastery(conn, user, alias)
    assert stored is not None
    assert stored.contrary_rows == 0


def test_right_course_answer_writes_the_trainer_state_once(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    set_mastery(conn, user, concept, 0.55, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(1, 0)))
    assert _known_row(conn, user, concept) == ("learning", "trainer")
    assert _verdicts(conn, user) == ["correct"]


def test_partial_course_answer_still_writes_the_trainer_state(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    set_mastery(conn, user, concept, 0.75, 0, AT)
    _save(conn, user, course, 0, _doc(i1=(2, 1)))
    assert _known_row(conn, user, concept) == ("known", "trainer")
    assert _verdicts(conn, user) == ["partial"]


def test_course_title_is_read_once_for_two_risen_items(conn: psycopg.Connection[Any]) -> None:
    user, course, concept = _setup(conn)
    add_item_map(conn, user, course, {"i2": concept})
    counting = _CountingConnection(conn)
    save_progress(
        cast(psycopg.Connection[Any], counting),
        user,
        course,
        0,
        _doc(i1=(1, 0), i2=(0, 1)),
        at=AT,
        **RULES,
    )
    assert _verdicts(conn, user) == ["correct", "wrong"]
    assert counting.title_reads == 1


class _CountingConnection:
    """Forwards every call to a real connection and counts the reads of a course title."""

    def __init__(self, conn: psycopg.Connection[Any]) -> None:
        self._conn = conn
        self.title_reads = 0

    def execute(self, query: str, *args: Any, **kwargs: Any) -> Any:
        if "SELECT title FROM course" in query:
            self.title_reads += 1
        return self._conn.execute(query, *args, **kwargs)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._conn, name)
