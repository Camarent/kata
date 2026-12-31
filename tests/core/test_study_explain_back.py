"""Explain back (task-14): prompt labels and anchors, reply rules, never-lower known, isolation, follow-up."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import patch

import psycopg
import pytest
from kata_core.config import STUDY_SECTION, Config, ConfigError
from kata_core.jobs.queue import claim_next, complete, get_job, store_output
from kata_core.study.asks import EXPLAIN_BACK, STUDY_ASK_KIND, TUTOR, Ask, ask_from_job, queue_ask
from kata_core.study.misconceptions import DEFAULT_RETEST_DAYS
from kata_core.study.explain_back import (
    RETEST_DAYS_KEY,
    FollowUp,
    apply_reply,
    queue_explain_back,
    read_outcome,
)
from kata_core.study.known import get_known
from kata_core.study.lines import parse_reply
from kata_core.study.prompts import LINE_FIELDS
from support.concepts import seed_concept
from support.learning import seed_known
from support.scratch_db import ScratchDatabase
from fakes.study_replies import EXPLAIN_BACK_REPLY

T0 = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
LEASE_SECONDS = 60
EXPLANATION = "A cell is the unit of life; its membrane guards entry."


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def _seed(conn: psycopg.Connection[Any], user_id: int) -> dict[str, int]:
    """Cell requires Membrane. Cell has two core points and one detail point; Membrane has one.

    An edge is listed only when the other concept has a visible point, so Membrane needs one.
    """
    cell = seed_concept(conn, "Cell", user_id)
    membrane = seed_concept(conn, "Membrane", user_id)
    conn.execute(
        "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) VALUES (%s, %s, 'requires')",
        (cell, membrane),
    )
    ids = {"cell": cell, "membrane": membrane}
    points = [
        ("core", "What is a cell?", "the unit of life", "k1"),
        ("core", "What does the membrane do?", "guards entry", "k2"),
        ("detail", "How big is a cell?", "small", "k3"),
    ]
    for index, (priority, question, answer, key) in enumerate(points, start=1):
        row = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
            "VALUES (%s, %s, %s, %s, 'recall', %s) RETURNING id",
            (ids["cell"], question, answer, priority, key),
        ).fetchone()
        assert row is not None
        ids[f"p{index}"] = int(row[0])
    membrane_point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
        "VALUES (%s, 'What is a membrane?', 'a boundary', 'core', 'recall', 'k4') RETURNING id",
        (ids["membrane"],),
    ).fetchone()
    assert membrane_point is not None
    ids["membrane_point"] = int(membrane_point[0])
    return ids


def _queue(conn: psycopg.Connection[Any], user: int, concept: int) -> Ask:
    job_id = queue_explain_back(conn, user, concept, EXPLANATION)
    job = get_job(conn, job_id, user)
    assert job is not None
    return ask_from_job(job)


def _reply(conn: psycopg.Connection[Any], ask: Ask, reply: str) -> None:
    lines = parse_reply(reply, LINE_FIELDS[EXPLAIN_BACK]).lines
    apply_reply(conn, ask, lines, now=lambda: T0)


def _attempts(conn: psycopg.Connection[Any], user: int) -> list[tuple[Any, ...]]:
    return list(
        conn.execute(
            "SELECT point_id, concept_id, verdict, wrong_kind, wrong_detail, mode, qtype, grader "
            "FROM study_attempts WHERE user_id = %s ORDER BY id",
            (user,),
        ).fetchall()
    )


def test_prompt_labels_core_points_first_and_names_known_anchor(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        seed_known(conn, alice, ids["membrane"], "known", "confirmed", None)
        ask = _queue(conn, alice, ids["cell"])
    assert ask.purpose == EXPLAIN_BACK
    assert ask.ref_ids == {
        "concept": ids["cell"],
        "core_count": 2,
        "1": ids["p1"],
        "2": ids["p2"],
        "3": ids["p3"],
    }
    assert "\n1: What is a cell? Answer: the unit of life\n" in ask.prompt
    assert "\n3: How big is a cell? Answer: small\n" in ask.prompt
    assert "Point 1" not in ask.prompt
    assert "\nPoint " not in ask.prompt
    assert "Related concepts: Membrane" in ask.prompt


def test_reply_writes_one_concept_attempt_then_point_attempts(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        ask = _queue(conn, alice, ids["cell"])
        _reply(conn, ask, EXPLAIN_BACK_REPLY)
        rows = _attempts(conn, alice)
    assert rows == [
        (None, ids["cell"], "partial", None, "", "explain_back", "explain", "model"),
        (ids["p2"], ids["cell"], "wrong", "missing", "", "explain_back", "explain", "model"),
        (
            ids["p3"],
            ids["cell"],
            "wrong",
            "wrong_fact",
            "says the expiry is never set",
            "explain_back",
            "explain",
            "model",
        ),
    ]


@pytest.mark.parametrize(
    "reply, verdict",
    [
        pytest.param("COVERED|1\nCOVERED|2\nCOVERED|3\n", "correct", id="all_core_covered"),
        pytest.param(
            "COVERED|1\nCOVERED|2\nWRONG|3|off\n", "partial", id="wrong_point_blocks_correct"
        ),
        pytest.param("COVERED|1\n", "partial", id="some_core_covered"),
        pytest.param("MISSED|1\nMISSED|2\n", "wrong", id="no_point_covered"),
    ],
)
def test_concept_verdict_follows_core_coverage(
    db: ScratchDatabase, reply: str, verdict: str
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        ask = _queue(conn, alice, ids["cell"])
        _reply(conn, ask, reply)
        rows = _attempts(conn, alice)
    concept_rows = [row for row in rows if row[0] is None]
    assert [row[2] for row in concept_rows] == [verdict]


def test_unknown_label_is_dropped(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        ask = _queue(conn, alice, ids["cell"])
        _reply(conn, ask, "COVERED|9\nMISSED|2\n")
        rows = _attempts(conn, alice)
    assert [row[0] for row in rows] == [None, ids["p2"]]


def test_reply_with_only_unknown_labels_writes_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        ask = _queue(conn, alice, ids["cell"])
        _reply(conn, ask, "COVERED|9\n")
        rows = _attempts(conn, alice)
        state = get_known(conn, alice, ids["cell"])
    assert rows == []
    assert state is None


def test_wrong_explanation_keeps_a_known_concept_and_opens_a_lower_question(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        seed_known(conn, alice, ids["cell"], "known", "confirmed", None)
        ask = _queue(conn, alice, ids["cell"])
        _reply(conn, ask, "MISSED|1\nMISSED|2\nWRONG|3|off\n")
        state = get_known(conn, alice, ids["cell"])
        questions = conn.execute(
            "SELECT a.answer FROM study_lower_questions q "
            "JOIN study_known_history h ON h.id = q.history_id "
            "JOIN study_attempts a ON a.id = h.attempt_id "
            "WHERE q.user_id = %s AND q.concept_id = %s AND q.status = 'open'",
            (alice, ids["cell"]),
        ).fetchall()
    assert state is not None
    assert (state.state, state.confidence) == ("known", "confirmed")
    assert questions == [(EXPLANATION,)]


def _concept_history(conn: psycopg.Connection[Any], user: int, concept: int) -> int:
    row = conn.execute(
        "SELECT COUNT(*) FROM study_known_history WHERE user_id = %s AND concept_id = %s",
        (user, concept),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _open_questions(conn: psycopg.Connection[Any], user: int, concept: int) -> int:
    row = conn.execute(
        "SELECT COUNT(*) FROM study_lower_questions WHERE user_id = %s AND concept_id = %s "
        "AND status = 'open'",
        (user, concept),
    ).fetchone()
    assert row is not None
    return int(row[0])


_CORRECT_REPLY = "COVERED|1\nCOVERED|2\nCOVERED|3\n"
_PARTIAL_REPLY = "COVERED|1\n"
_WRONG_REPLY = "MISSED|1\nMISSED|2\n"


@pytest.mark.parametrize(
    "reply",
    [
        pytest.param(_CORRECT_REPLY, id="correct"),
        pytest.param(_PARTIAL_REPLY, id="partial"),
        pytest.param(_WRONG_REPLY, id="wrong"),
    ],
)
def test_reply_on_a_concept_without_state_writes_one_history_row_and_moves_it_to_learning(
    db: ScratchDatabase, reply: str
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        ask = _queue(conn, alice, ids["cell"])
        _reply(conn, ask, reply)
        state = get_known(conn, alice, ids["cell"])
        history = _concept_history(conn, alice, ids["cell"])
        questions = _open_questions(conn, alice, ids["cell"])
    assert history == 1
    assert state is not None
    assert (state.state, state.confidence) == ("learning", "provisional")
    assert questions == 0


@pytest.mark.parametrize(
    ("reply", "opens_question"),
    [
        pytest.param(_CORRECT_REPLY, 0, id="correct"),
        pytest.param(_PARTIAL_REPLY, 0, id="partial"),
        pytest.param(_WRONG_REPLY, 1, id="wrong"),
    ],
)
def test_reply_on_a_known_concept_writes_one_history_row_and_keeps_its_state(
    db: ScratchDatabase, reply: str, opens_question: int
) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        seed_known(conn, alice, ids["cell"], "known", "confirmed", None)
        before = _concept_history(conn, alice, ids["cell"])
        ask = _queue(conn, alice, ids["cell"])
        _reply(conn, ask, reply)
        state = get_known(conn, alice, ids["cell"])
        history = _concept_history(conn, alice, ids["cell"]) - before
        questions = _open_questions(conn, alice, ids["cell"])
    assert history == 1
    assert state is not None
    assert (state.state, state.confidence) == ("known", "confirmed")
    assert questions == opens_question


def test_ask_queued_without_an_explanation_reads_an_empty_answer(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        job_id = queue_ask(conn, alice, TUTOR, EXPLAIN_BACK, "prompt", {"concept": ids["cell"]})
        job = get_job(conn, job_id, alice)
    assert job is not None
    assert ask_from_job(job).answer == ""


def test_partial_explanation_keeps_a_known_concept_known(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        seed_known(conn, alice, ids["cell"], "known", "confirmed", None)
        ask = _queue(conn, alice, ids["cell"])
        _reply(conn, ask, "COVERED|1\nMISSED|2\n")
        state = get_known(conn, alice, ids["cell"])
    assert state is not None
    assert (state.state, state.confidence) == ("known", "confirmed")


def test_explanation_moves_an_unknown_concept_to_learning(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        ask = _queue(conn, alice, ids["cell"])
        _reply(conn, ask, "COVERED|1\n")
        state = get_known(conn, alice, ids["cell"])
    assert state is not None
    assert state.state == "learning"


def test_other_users_cannot_queue_or_read_an_explain_back(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        bob = _user(conn, "bob")
        _seed(conn, alice)
        nucleus = seed_concept(conn, "Nucleus", alice)
        conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key, "
            "owner_user_id) VALUES (%s, 'Private?', 'yes', 'core', 'recall', 'kp', %s)",
            (nucleus, alice),
        )
        with pytest.raises(LookupError, match="not visible"):
            queue_explain_back(conn, bob, nucleus, EXPLANATION)
        job_id = queue_explain_back(conn, alice, nucleus, EXPLANATION)
        assert read_outcome(conn, job_id, bob) is None
        assert read_outcome(conn, job_id, alice) is not None


def test_concept_without_any_points_is_refused(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        bare = seed_concept(conn, "Bare", alice)
        with pytest.raises(ValueError, match="no visible points"):
            queue_explain_back(conn, alice, bare, EXPLANATION)


def test_follow_up_asks_about_the_first_missed_core_point(db: ScratchDatabase) -> None:
    reply = (
        "COVERED|1\nMISSED|2\nMISSED|3\n"
        "ASK|3|How big is a cell?\nASK|2|What does the membrane do?\n"
    )
    with db.connect() as conn:
        alice = _user(conn, "alice")
        ids = _seed(conn, alice)
        ask = _queue(conn, alice, ids["cell"])
        pending = read_outcome(conn, ask.job_id, alice)
        claim_next(conn, alice, T0, LEASE_SECONDS, kinds=(STUDY_ASK_KIND,))
        store_output(conn, ask.job_id, alice, {"raw": reply})
        complete(conn, ask.job_id, alice, None)
        outcome = read_outcome(conn, ask.job_id, alice)
    assert pending is not None and pending.status == "pending" and pending.result is None
    assert outcome is not None and outcome.status == "answered"
    assert outcome.result is not None
    assert outcome.result.missed == (ids["p2"], ids["p3"])
    assert outcome.follow_up == FollowUp(point_id=ids["p2"], question="What does the membrane do?")


def test_retest_gap_comes_from_the_config(db: ScratchDatabase) -> None:
    config = Config(sections={STUDY_SECTION: {RETEST_DAYS_KEY: 14}})
    with patch("kata_core.study.settings.process_config", return_value=config):
        with db.connect() as conn:
            alice = _user(conn, "alice")
            ids = _seed(conn, alice)
            ask = _queue(conn, alice, ids["cell"])
            _reply(conn, ask, EXPLAIN_BACK_REPLY)
            rows = conn.execute(
                "SELECT retest_after FROM study_misconceptions WHERE user_id = %s", (alice,)
            ).fetchall()
    assert [row[0] for row in rows] == [T0 + timedelta(days=14)]


def test_retest_gap_falls_back_to_the_default_when_the_key_is_missing(db: ScratchDatabase) -> None:
    config = Config(sections={STUDY_SECTION: {}})
    with patch("kata_core.study.settings.process_config", return_value=config):
        with db.connect() as conn:
            alice = _user(conn, "alice")
            ids = _seed(conn, alice)
            ask = _queue(conn, alice, ids["cell"])
            _reply(conn, ask, EXPLAIN_BACK_REPLY)
            rows = conn.execute(
                "SELECT retest_after FROM study_misconceptions WHERE user_id = %s", (alice,)
            ).fetchall()
    assert [row[0] for row in rows] == [T0 + timedelta(days=DEFAULT_RETEST_DAYS)]


def test_invalid_retest_days_in_config_raises_and_writes_no_row(db: ScratchDatabase) -> None:
    with patch(
        "kata_core.study.settings.process_config",
        side_effect=ConfigError(
            "study.misconception_retest_days must be a whole number of days >= 1"
        ),
    ):
        with db.connect() as conn:
            alice = _user(conn, "alice")
            ids = _seed(conn, alice)
            ask = _queue(conn, alice, ids["cell"])
            with pytest.raises(ConfigError, match="misconception_retest_days"):
                _reply(conn, ask, EXPLAIN_BACK_REPLY)
            rows = conn.execute(
                "SELECT retest_after FROM study_misconceptions WHERE user_id = %s", (alice,)
            ).fetchall()
    assert rows == []
