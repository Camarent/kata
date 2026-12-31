"""Cold tests (task-5): lazy pick per interval, pass and fail outcomes, user isolation."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
import pytest
from kata_core.storage.users import create_user
from kata_core.study.cold_tests import ColdTest, pick_cold_test, record_cold_test_answer
from kata_core.study.known import get_known, known_for_user
from kata_core.study.scheduler import Verdict
from support.concepts import seed_concept
from support.learning import seed_known
from support.scratch_db import ScratchDatabase

START = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
INTERVAL_DAYS = 30
KNOWN_NAMES = ("Cell", "Membrane", "Nucleus")
GIVEN_ANSWER = "given answer"


@pytest.fixture
def user_a(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        return create_user(conn, "alice")


@pytest.fixture
def user_b(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        return create_user(conn, "bob")


def _point(conn: psycopg.Connection[Any], concept_id: int, priority: str, key: str) -> int:
    row = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, 'q', 'a', %s, 'recall', %s) RETURNING id",
        (concept_id, priority, key),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _seed_known(
    conn: psycopg.Connection[Any], user_id: int, names: tuple[str, ...]
) -> dict[str, int]:
    """Make each named concept known for `user_id`, with one core and one detail point per concept."""
    ids: dict[str, int] = {}
    for name in names:
        concept_id = seed_concept(conn, name, user_id)
        seed_known(conn, user_id, concept_id, "known", "confirmed", None)
        ids[f"{name}:core"] = _point(conn, concept_id, "core", f"{name}-core")
        ids[f"{name}:detail"] = _point(conn, concept_id, "detail", f"{name}-detail")
        ids[name] = concept_id
    return ids


def _pick(conn: psycopg.Connection[Any], user_id: int, now: datetime) -> ColdTest | None:
    return pick_cold_test(conn, user_id, now, INTERVAL_DAYS)


def _answer(
    conn: psycopg.Connection[Any], test: ColdTest, point_id: int, verdict: Verdict, at: datetime
) -> int:
    return record_cold_test_answer(conn, test, point_id, verdict, "exact", at, answer=GIVEN_ANSWER)


def _lower_questions(
    conn: psycopg.Connection[Any], user_id: int, concept_id: int
) -> list[tuple[Any, ...]]:
    """The open lower questions of a concept, each as the asked question, the answer and the attempt."""
    return conn.execute(
        "SELECT a.asked, a.answer, h.attempt_id FROM study_lower_questions q "
        "JOIN study_known_history h ON h.id = q.history_id "
        "JOIN study_attempts a ON a.id = h.attempt_id "
        "WHERE q.user_id = %s AND q.concept_id = %s AND q.status = 'open'",
        (user_id, concept_id),
    ).fetchall()


def _pick_then_remove(
    conn: psycopg.Connection[Any], user_id: int, now: datetime
) -> ColdTest | None:
    """Pick, then delete the committed cold test so the next pick starts from the same state."""
    picked = _pick(conn, user_id, now)
    conn.execute("DELETE FROM study_cold_tests WHERE user_id = %s", (user_id,))
    conn.commit()
    return picked


def test_equal_inputs_pick_the_same_concept(db: ScratchDatabase, user_a: int) -> None:
    with db.connect() as conn:
        ids = _seed_known(conn, user_a, KNOWN_NAMES)
        conn.commit()
        first = _pick_then_remove(conn, user_a, START)
        second = _pick_then_remove(conn, user_a, START)
    assert first is not None and second is not None
    assert first.concept_id == second.concept_id
    assert first.concept_id in {ids[name] for name in KNOWN_NAMES}


def test_a_later_month_may_pick_another_concept(db: ScratchDatabase, user_a: int) -> None:
    with db.connect() as conn:
        _seed_known(conn, user_a, KNOWN_NAMES)
        conn.commit()
        picks = set()
        for month in range(1, 13):
            picked = _pick_then_remove(conn, user_a, datetime(2027, month, 1, 9, 0, tzinfo=UTC))
            assert picked is not None
            picks.add(picked.concept_id)
    assert len(picks) > 1


def test_no_second_pick_inside_the_interval(db: ScratchDatabase, user_a: int) -> None:
    with db.connect() as conn:
        ids = _seed_known(conn, user_a, KNOWN_NAMES)
        first = _pick(conn, user_a, START)
        assert first is not None
        core_point = {ids[name]: ids[f"{name}:core"] for name in KNOWN_NAMES}[first.concept_id]
        _answer(conn, first, core_point, "correct", START)
        inside = _pick(conn, user_a, START + timedelta(days=INTERVAL_DAYS - 1, hours=23))
        on_interval = _pick(conn, user_a, START + timedelta(days=INTERVAL_DAYS))
    assert inside is None
    assert on_interval is not None
    assert on_interval.id != first.id


def test_second_pick_after_a_committed_first_pick_is_none_across_connections(
    db: ScratchDatabase, user_a: int
) -> None:
    with db.connect() as first_conn:
        ids = _seed_known(first_conn, user_a, KNOWN_NAMES)
        first_conn.commit()
        first = _pick(first_conn, user_a, START)
        assert first is not None
        core_point = {ids[name]: ids[f"{name}:core"] for name in KNOWN_NAMES}[first.concept_id]
        _answer(first_conn, first, core_point, "correct", START)
        first_conn.commit()
    with db.connect() as second_conn:
        second = _pick(second_conn, user_a, START + timedelta(days=1))
        count = second_conn.execute(
            "SELECT count(*) FROM study_cold_tests WHERE user_id = %s", (user_a,)
        ).fetchone()
    assert second is None
    assert count is not None and int(count[0]) == 1


def test_open_cold_test_is_returned_again_not_duplicated(db: ScratchDatabase, user_a: int) -> None:
    with db.connect() as conn:
        _seed_known(conn, user_a, KNOWN_NAMES)
        first = _pick(conn, user_a, START)
        again = _pick(conn, user_a, START + timedelta(days=1))
        count = conn.execute(
            "SELECT count(*) FROM study_cold_tests WHERE user_id = %s", (user_a,)
        ).fetchone()
    assert first is not None and again is not None
    assert again.id == first.id
    assert count is not None and int(count[0]) == 1


def test_no_pick_without_a_known_concept(db: ScratchDatabase, user_a: int) -> None:
    with db.connect() as conn:
        concept_id = seed_concept(conn, "Cell", user_a)
        seed_known(conn, user_a, concept_id, "learning", "provisional", None)
        picked = _pick(conn, user_a, START)
    assert picked is None


def test_pass_keeps_known_and_writes_pass_outcome(db: ScratchDatabase, user_a: int) -> None:
    with db.connect() as conn:
        ids = _seed_known(conn, user_a, ("Cell",))
        test = _pick(conn, user_a, START)
        assert test is not None
        attempt_id = _answer(conn, test, ids["Cell:core"], "correct", START)
        known = get_known(conn, user_a, ids["Cell"])
        row = conn.execute(
            "SELECT outcome, attempt_id FROM study_cold_tests WHERE id = %s", (test.id,)
        ).fetchone()
        mode = conn.execute(
            "SELECT mode FROM study_attempts WHERE id = %s", (attempt_id,)
        ).fetchone()
        evidence = conn.execute(
            "SELECT count(*) FROM study_known_history WHERE attempt_id = %s", (attempt_id,)
        ).fetchone()
    assert known is not None and known.state == "known" and known.confidence == "confirmed"
    assert row == ("pass", attempt_id)
    assert mode == ("cold_test",)
    assert evidence == (1,)


def test_fail_on_core_point_keeps_known_and_opens_a_lower_question(
    db: ScratchDatabase, user_a: int
) -> None:
    with db.connect() as conn:
        ids = _seed_known(conn, user_a, ("Cell",))
        test = _pick(conn, user_a, START)
        assert test is not None
        attempt_id = _answer(conn, test, ids["Cell:core"], "wrong", START)
        known = get_known(conn, user_a, ids["Cell"])
        outcome = conn.execute(
            "SELECT outcome FROM study_cold_tests WHERE id = %s", (test.id,)
        ).fetchone()
        questions = _lower_questions(conn, user_a, ids["Cell"])
    assert known is not None and known.state == "known"
    assert outcome == ("fail",)
    assert questions == [("q", GIVEN_ANSWER, attempt_id)]


def test_fail_on_detail_point_keeps_known_and_opens_a_lower_question(
    db: ScratchDatabase, user_a: int
) -> None:
    with db.connect() as conn:
        ids = _seed_known(conn, user_a, ("Cell",))
        test = _pick(conn, user_a, START)
        assert test is not None
        attempt_id = _answer(conn, test, ids["Cell:detail"], "wrong", START)
        known = get_known(conn, user_a, ids["Cell"])
        outcome = conn.execute(
            "SELECT outcome FROM study_cold_tests WHERE id = %s", (test.id,)
        ).fetchone()
        questions = _lower_questions(conn, user_a, ids["Cell"])
    assert known is not None and known.state == "known"
    assert outcome == ("fail",)
    assert questions == [("q", GIVEN_ANSWER, attempt_id)]


def test_answer_for_another_users_cold_test_is_refused(
    db: ScratchDatabase, user_a: int, user_b: int
) -> None:
    with db.connect() as conn:
        ids = _seed_known(conn, user_a, ("Cell",))
        _seed_known(conn, user_b, ("Membrane",))
        test_a = _pick(conn, user_a, START)
        assert test_a is not None
        stolen = ColdTest(test_a.id, user_b, test_a.concept_id, test_a.due_on, None, None)
        with pytest.raises(ValueError, match="not open for user"):
            _answer(conn, stolen, ids["Cell:core"], "wrong", START)
        known_a = get_known(conn, user_a, ids["Cell"])
    assert known_a is not None and known_a.state == "known"


def test_user_isolation_of_the_interval(db: ScratchDatabase, user_a: int, user_b: int) -> None:
    with db.connect() as conn:
        _seed_known(conn, user_a, ("Cell",))
        _seed_known(conn, user_b, ("Membrane",))
        test_a = _pick(conn, user_a, START)
        test_b = _pick(conn, user_b, START)
        ready_b = known_for_user(conn, user_b)
    assert test_a is not None and test_b is not None
    assert test_b.user_id == user_b
    assert test_b.concept_id == ready_b[0].concept_id
    assert test_b.id != test_a.id
