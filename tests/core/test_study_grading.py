"""Answer grading (task-12): exact path, short-answer all-words rule, model path, quote, apply_reply."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.jobs.queue import enqueue, get_job
from kata_core.study.asks import (
    EXPLAIN_BACK,
    GRADE,
    STUDY_ASK_KIND,
    STUDY_QUICK,
    ask_from_job,
    queue_ask,
    read_ask,
)
from kata_core.config import Config
from kata_core.study.grading import (
    apply_reply,
    grade_recall,
    grading_model,
    STUDY_QUIZ_EVIDENCE_KIND,
    read_grade,
    recorded_answer,
)
from kata_core.storage.lower_questions import concept_record
from kata_core.study.known import get_known
from kata_core.study.lines import parse_reply
from kata_core.study.prompts import GRADE_PROMPT_VERSION, LINE_FIELDS
from fakes.study_replies import GRADE_REPLY
from support.concepts import seed_concept
from support.learning import seed_known
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
QUESTION = "What does a lease expiry release?"
QUOTE = "A lease expiry makes the job claimable again."
STORED = "The job becomes claimable again."
STORED_SHORT = "Job becomes claimable again"
STORED_FIVE_WORDS = "Job becomes claimable again soon"


def _seed(conn: psycopg.Connection[Any], answer: str) -> dict[str, int]:
    """Insert one user, one concept and one recall point with a quote; return their ids."""
    user = conn.execute("INSERT INTO users (name) VALUES ('alice') RETURNING id").fetchone()
    assert user is not None
    concept = seed_concept(conn, "Lease", int(user[0]))
    point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, quote, priority, qtype, identity_key) "
        "VALUES (%s, %s, %s, %s, 'core', 'recall', 'k1') RETURNING id",
        (concept, QUESTION, answer, QUOTE),
    ).fetchone()
    assert point is not None
    return {"user": int(user[0]), "concept": concept, "point": int(point[0])}


def _attempts(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    return list(
        conn.execute(
            "SELECT user_id, point_id, verdict, grader, model, prompt_version, asked, answer "
            "FROM study_attempts ORDER BY id"
        ).fetchall()
    )


def _queued_grade_ask(conn: psycopg.Connection[Any], ids: dict[str, int], answer: str) -> int:
    """Drive the model path and return the ask's job id."""
    result = grade_recall(conn, ids["user"], ids["point"], answer, at=T0)
    assert result.status == "pending"
    assert result.ask_id is not None
    return result.ask_id


def test_exact_match_grades_correct_and_returns_the_quote(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED)
        result = grade_recall(
            conn, ids["user"], ids["point"], "the job becomes claimable again", at=T0
        )
        assert result.status == "graded"
        assert result.verdict == "correct"
        assert result.quote == QUOTE
        attempts = _attempts(conn)
        assert len(attempts) == 1
        row = attempts[0]
        assert row[0] == ids["user"] and row[1] == ids["point"]
        assert row[2] == "correct" and row[3] == "exact"
        assert row[6] == QUESTION and row[7] == "the job becomes claimable again"


def test_exact_correct_answer_records_one_study_quiz_evidence_row_and_keeps_the_state(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED)
        seed_known(conn, ids["user"], ids["concept"], "known", "confirmed", None)
        before = concept_record(conn, ids["user"], ids["concept"])
        grade_recall(conn, ids["user"], ids["point"], "the job becomes claimable again", at=T0)
        after = concept_record(conn, ids["user"], ids["concept"])
    assert len(after.evidence) == len(before.evidence) + 1
    assert [e.kind for e in after.evidence].count(STUDY_QUIZ_EVIDENCE_KIND) == 1
    assert after.state == "known"


def test_short_stored_answer_matches_when_every_stored_word_appears(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_SHORT)
        learner = "well the job becomes claimable again today"
        result = grade_recall(conn, ids["user"], ids["point"], learner, at=T0)
        assert result.status == "graded"
        assert result.verdict == "correct"
        assert result.quote == QUOTE
        attempts = _attempts(conn)
        assert len(attempts) == 1
        assert attempts[0][2] == "correct" and attempts[0][3] == "exact"


def test_five_word_stored_answer_goes_to_the_model_path(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        learner = "the job becomes claimable again soon enough"
        result = grade_recall(conn, ids["user"], ids["point"], learner, at=T0)
        assert result.status == "pending"
        assert result.verdict is None
        assert result.quote == QUOTE
        assert result.ask_id is not None
        state = read_ask(conn, result.ask_id, ids["user"])
        assert state is not None and state.status == "pending"
        job = get_job(conn, result.ask_id, ids["user"])
        assert job is not None and job.kind == STUDY_ASK_KIND
        assert _attempts(conn) == []


@pytest.mark.parametrize(
    "reply, verdict",
    [
        pytest.param("GRADE|correct|exact recall\n", "correct", id="correct"),
        pytest.param("GRADE|wrong|misses the expiry time\n", "wrong", id="wrong"),
        pytest.param(GRADE_REPLY, "partial", id="canned-partial"),
    ],
)
def test_apply_reply_maps_the_verdict_word_and_writes_a_model_attempt(
    db: ScratchDatabase, reply: str, verdict: str
) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        learner = "the job becomes claimable again soon enough"
        job_id = _queued_grade_ask(conn, ids, learner)
        job = get_job(conn, job_id, ids["user"])
        assert job is not None
        ask = ask_from_job(job)
        apply_reply(conn, ask, parse_reply(reply, LINE_FIELDS[GRADE]).lines)
        attempts = _attempts(conn)
        assert len(attempts) == 1
        row = attempts[0]
        assert row[0] == ids["user"] and row[1] == ids["point"]
        assert row[2] == verdict and row[3] == "model"
        assert row[5] == GRADE_PROMPT_VERSION
        assert row[6] == QUESTION and row[7] == learner


@pytest.mark.parametrize(
    "reply, expected_state",
    [
        pytest.param("GRADE|wrong|misses the expiry time\n", "known", id="wrong-keeps-known"),
        pytest.param(GRADE_REPLY, "known", id="partial-keeps"),
        pytest.param("GRADE|correct|exact recall\n", "known", id="correct-keeps"),
    ],
)
def test_apply_reply_keeps_known_state_on_every_verdict(
    db: ScratchDatabase, reply: str, expected_state: str
) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        seed_known(conn, ids["user"], ids["concept"], "known", "confirmed", None)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        job = get_job(conn, job_id, ids["user"])
        assert job is not None
        apply_reply(conn, ask_from_job(job), parse_reply(reply, LINE_FIELDS[GRADE]).lines)
        known = get_known(conn, ids["user"], ids["concept"])
    assert known is not None and known.state == expected_state


def test_apply_reply_wrong_leaves_another_users_known_row_unchanged(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        other = conn.execute("INSERT INTO users (name) VALUES ('bob') RETURNING id").fetchone()
        assert other is not None
        seed_known(conn, int(other[0]), ids["concept"], "known", "confirmed", None)
        seed_known(conn, ids["user"], ids["concept"], "known", "confirmed", None)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        job = get_job(conn, job_id, ids["user"])
        assert job is not None
        apply_reply(
            conn,
            ask_from_job(job),
            parse_reply("GRADE|wrong|misses the expiry time\n", LINE_FIELDS[GRADE]).lines,
        )
        alice = get_known(conn, ids["user"], ids["concept"])
        bob = get_known(conn, int(other[0]), ids["concept"])
    assert alice is not None and alice.state == "known"
    assert bob is not None and (bob.state, bob.confidence) == ("known", "confirmed")


def test_apply_reply_writes_the_model_name_from_the_ask_payload(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        payload = json.dumps(
            {
                "task_class": "study_quick",
                "purpose": GRADE,
                "prompt": "p",
                "ref_ids": {"point": ids["point"]},
                "question": QUESTION,
                "answer": "the job becomes claimable again soon enough",
                "mode": "daily",
                "model": "kata-l",
            }
        )
        job_id = enqueue(conn, ids["user"], payload, kind=STUDY_ASK_KIND)
        job = get_job(conn, job_id, ids["user"])
        assert job is not None
        apply_reply(conn, ask_from_job(job), parse_reply(GRADE_REPLY, LINE_FIELDS[GRADE]).lines)
        attempts = _attempts(conn)
        assert len(attempts) == 1
        assert attempts[0][3] == "model" and attempts[0][4] == "kata-l"


def test_grade_recall_carries_the_model_into_the_payload_and_the_attempt(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        result = grade_recall(
            conn,
            ids["user"],
            ids["point"],
            "the job becomes claimable again soon enough",
            at=T0,
            model="kata-l",
        )
        assert result.ask_id is not None
        job = get_job(conn, result.ask_id, ids["user"])
        assert job is not None
        assert json.loads(job.payload)["model"] == "kata-l"
        apply_reply(conn, ask_from_job(job), parse_reply(GRADE_REPLY, LINE_FIELDS[GRADE]).lines)
        attempts = _attempts(conn)
        assert len(attempts) == 1 and attempts[0][4] == "kata-l"


def _finish_ask(conn: psycopg.Connection[Any], job_id: int, status: str, raw: str | None) -> None:
    output = None if raw is None else json.dumps({"raw": raw})
    conn.execute(
        "UPDATE jobs SET status = %s, output = %s::jsonb WHERE id = %s",
        (status, output, job_id),
    )


def test_read_grade_is_pending_while_the_ask_is_queued(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        reading = read_grade(conn, job_id, ids["user"])
        assert reading is not None
        assert reading.status == "pending"
        assert reading.quote == QUOTE
        assert reading.ask_id == job_id


def test_read_grade_is_graded_with_verdict_quote_and_attempt(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        learner = "the job becomes claimable again soon enough"
        job_id = _queued_grade_ask(conn, ids, learner)
        reply = "GRADE|wrong|misses the expiry time\n"
        job = get_job(conn, job_id, ids["user"])
        assert job is not None
        apply_reply(conn, ask_from_job(job), parse_reply(reply, LINE_FIELDS[GRADE]).lines)
        _finish_ask(conn, job_id, "done", reply)
        reading = read_grade(conn, job_id, ids["user"])
        assert reading is not None
        assert reading.status == "graded"
        assert reading.verdict == "wrong"
        assert reading.quote == QUOTE
        stored = conn.execute("SELECT id FROM study_attempts ORDER BY id").fetchone()
        assert stored is not None
        assert reading.attempt_id == stored[0]


def test_read_grade_is_failed_when_the_reply_has_no_usable_grade_line(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        _finish_ask(conn, job_id, "done", "no grade line here\n")
        reading = read_grade(conn, job_id, ids["user"])
        assert reading is not None
        assert reading.status == "failed"
        assert _attempts(conn) == []


def test_read_grade_is_failed_when_the_ask_failed(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        _finish_ask(conn, job_id, "failed", None)
        reading = read_grade(conn, job_id, ids["user"])
        assert reading is not None
        assert reading.status == "failed"


def test_read_grade_is_none_for_another_users_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        bob = conn.execute("INSERT INTO users (name) VALUES ('bob') RETURNING id").fetchone()
        assert bob is not None
        assert read_grade(conn, job_id, int(bob[0])) is None


def test_read_grade_is_none_for_a_foreign_private_point(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        bob = conn.execute("INSERT INTO users (name) VALUES ('bob') RETURNING id").fetchone()
        assert bob is not None
        conn.execute(
            "UPDATE kg_points SET owner_user_id = %s WHERE id = %s", (bob[0], ids["point"])
        )
        assert read_grade(conn, job_id, ids["user"]) is None


def test_read_grade_still_grades_an_own_private_point(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        conn.execute(
            "UPDATE kg_points SET owner_user_id = %s WHERE id = %s", (ids["user"], ids["point"])
        )
        reading = read_grade(conn, job_id, ids["user"])
        assert reading is not None
        assert reading.status == "pending"
        assert reading.quote == QUOTE


def test_recorded_answer_is_none_for_a_foreign_private_point(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        bob = conn.execute("INSERT INTO users (name) VALUES ('bob') RETURNING id").fetchone()
        assert bob is not None
        conn.execute(
            "UPDATE kg_points SET owner_user_id = %s WHERE id = %s", (bob[0], ids["point"])
        )
        assert recorded_answer(conn, ids["user"], ids["point"], ("daily",), T0) is None


def test_read_grade_is_none_for_a_merged_shared_point(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        target = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key) "
            "VALUES (%s, 'merge target', 'a', 'core', 'recall', 'k2') RETURNING id",
            (ids["concept"],),
        ).fetchone()
        assert target is not None
        conn.execute(
            "UPDATE kg_points SET merged_into = %s WHERE id = %s", (target[0], ids["point"])
        )
        assert read_grade(conn, job_id, ids["user"]) is None
        assert recorded_answer(conn, ids["user"], ids["point"], ("daily",), T0) is None


def test_read_grade_is_none_for_a_point_reported_by_the_caller(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        conn.execute(
            "INSERT INTO study_reports (user_id, entity, entity_id, status) "
            "VALUES (%s, 'point', %s, 'open')",
            (ids["user"], ids["point"]),
        )
        assert read_grade(conn, job_id, ids["user"]) is None
        assert recorded_answer(conn, ids["user"], ids["point"], ("daily",), T0) is None


def test_read_grade_is_none_for_a_missing_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        assert read_grade(conn, 999_999, ids["user"]) is None


def test_read_grade_is_none_for_an_ask_of_another_purpose(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = queue_ask(
            conn, ids["user"], STUDY_QUICK, EXPLAIN_BACK, "p", {"point": ids["point"]}
        )
        assert read_grade(conn, job_id, ids["user"]) is None


def test_grading_model_is_the_first_tier_of_the_study_quick_chain() -> None:
    tier = {"deadline_seconds": 30, "soft_limit_tokens": 0, "soft_limit_calls": 0, "model": ""}
    config = Config(
        sections={
            "models": {"local_enabled": True, "cloud_retry_backoff_seconds": 2},
            "model_tiers": {
                "small": {**tier, "engine": "local"},
                "big": {**tier, "engine": "cloud", "model": "m"},
            },
            "model_chains": {"study_quick": ["small", "big"]},
        }
    )
    assert grading_model(config) == "small"


def test_unknown_verdict_word_is_dropped_and_no_attempt_is_written(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        ids = _seed(conn, STORED_FIVE_WORDS)
        job_id = _queued_grade_ask(conn, ids, "the job becomes claimable again soon enough")
        job = get_job(conn, job_id, ids["user"])
        assert job is not None
        apply_reply(
            conn,
            ask_from_job(job),
            parse_reply("GRADE|maybe|not a known verdict\n", LINE_FIELDS[GRADE]).lines,
        )
        assert _attempts(conn) == []
