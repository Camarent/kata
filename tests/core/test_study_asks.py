"""Study asks: queue and read back per user, prompt line formats, reply dispatch by purpose."""

from __future__ import annotations

import sys
import types
from collections import Counter
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.jobs.queue import Job, claim_next, complete, get_job, store_output
from kata_core.study.asks import (
    ASSISTANT,
    EXPLAIN_BACK,
    GRADE,
    REWRITE,
    STUDY_ASK_KIND,
    TRANSCRIPT,
    TUTOR,
    Ask,
    ask_from_job,
    queue_ask,
    read_ask,
)
from kata_core.study import job_kinds
from kata_core.study.job_kinds import PURPOSE_TARGETS, dispatch_reply
from kata_core.study.lines import ParsedLine, parse_reply
from kata_core.study.prompts import (
    ASSISTANT_PROMPT_VERSION,
    EXPLAIN_BACK_PROMPT_VERSION,
    GRADE_PROMPT_VERSION,
    LINE_FIELDS,
    LINE_FORMAT,
    REWRITE_PROMPT_VERSION,
    SELECTION_CHAR_CAP,
    TRANSCRIPT_PROMPT_VERSION,
    AssistantParts,
    build_assistant_prompt,
    build_explain_back_prompt,
    build_grade_prompt,
    build_rewrite_prompt,
    build_transcript_prompt,
)
from support.scratch_db import ScratchDatabase
from fakes.study_replies import (
    ASSISTANT_REPLY,
    EXPLAIN_BACK_REPLY,
    GRADE_REPLY,
    OFFER_REPLY,
    REWRITE_REPLY,
)

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
LEASE_SECONDS = 60
STUB_MODULE = "study_asks_test_target"
REFS = {"concept": 7, "attempt": 3}


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def _queue(conn: psycopg.Connection[Any], user: int) -> int:
    return queue_ask(conn, user, "study_quick", GRADE, "grade this answer", REFS)


def test_queue_refuses_task_class_outside_study_quick_and_tutor(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        with pytest.raises(ValueError, match="study ask task class"):
            queue_ask(conn, user, "worker_bulk", GRADE, "grade this answer", REFS)
        count = conn.execute("SELECT count(*) FROM jobs WHERE kind = %s", (STUDY_ASK_KIND,))
        row = count.fetchone()
        assert row is not None
        assert row[0] == 0


def test_queued_ask_round_trips_its_payload(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _queue(conn, user)
        state = read_ask(conn, job_id, user)
        assert state is not None
        assert state.status == "pending"
        assert state.output is None
        ask = ask_from_job(_job(conn, job_id, user))
        assert ask == Ask(
            job_id=job_id,
            user_id=user,
            task_class="study_quick",
            purpose=GRADE,
            prompt="grade this answer",
            ref_ids=REFS,
        )


def _job(conn: psycopg.Connection[Any], job_id: int, user: int) -> Job:
    job = get_job(conn, job_id, user)
    assert job is not None
    return job


def test_ask_reads_answered_once_its_reply_is_stored(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = _queue(conn, user)
        claim_next(conn, user, T0, LEASE_SECONDS, kinds=(STUDY_ASK_KIND,))
        store_output(conn, job_id, user, {"raw": GRADE_REPLY})
        complete(conn, job_id, user, None)
        state = read_ask(conn, job_id, user)
        assert state is not None
        assert state.status == "answered"
        assert state.output == {"raw": GRADE_REPLY}


def test_another_user_cannot_read_an_ask(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        alice = _user(conn, "alice")
        bob = _user(conn, "bob")
        job_id = _queue(conn, alice)
        assert read_ask(conn, job_id, bob) is None


@pytest.fixture
def stub_target(monkeypatch: pytest.MonkeyPatch) -> list[tuple[Ask, tuple[ParsedLine, ...]]]:
    """A stub module registered under STUB_MODULE; its apply_reply records each call."""
    calls: list[tuple[Ask, tuple[ParsedLine, ...]]] = []

    def apply_reply(_conn: Any, ask: Ask, lines: tuple[ParsedLine, ...]) -> None:
        calls.append((ask, tuple(lines)))

    # importlib returns the sys.modules entry as is, so a namespace stands in for the module.
    monkeypatch.setitem(sys.modules, STUB_MODULE, types.SimpleNamespace(apply_reply=apply_reply))
    return calls


def _ask(purpose: str) -> Ask:
    return Ask(
        job_id=1,
        user_id=1,
        task_class="study_quick",
        purpose=purpose,
        prompt="p",
        ref_ids=REFS,
    )


def test_dispatch_hands_parsed_lines_to_the_purpose_target(
    db: ScratchDatabase, stub_target: list[tuple[Ask, tuple[ParsedLine, ...]]]
) -> None:
    targets = {GRADE: (STUB_MODULE, "apply_reply")}
    with db.connect() as conn:
        delivered = dispatch_reply(conn, _ask(GRADE), GRADE_REPLY, targets=targets)
    assert delivered is True
    assert len(stub_target) == 1
    ask, lines = stub_target[0]
    assert ask.purpose == GRADE
    assert lines == (
        ParsedLine(kind="GRADE", fields=("partial", "names the lease but not the expiry time")),
    )


def test_unknown_purpose_is_dropped_and_never_raises(
    db: ScratchDatabase,
    stub_target: list[tuple[Ask, tuple[ParsedLine, ...]]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dropped: Counter[str] = Counter()
    monkeypatch.setattr(job_kinds, "DROPPED_BY_PURPOSE", dropped)
    targets = {GRADE: (STUB_MODULE, "apply_reply")}
    with db.connect() as conn:
        delivered = dispatch_reply(conn, _ask("tutor_chat"), GRADE_REPLY, targets=targets)
    assert delivered is False
    assert stub_target == []
    assert dropped == Counter({"tutor_chat": 1})


@pytest.mark.parametrize(
    "purpose, reply",
    [
        pytest.param(REWRITE, REWRITE_REPLY, id="rewrite"),
        pytest.param(GRADE, GRADE_REPLY, id="grade"),
        pytest.param(EXPLAIN_BACK, EXPLAIN_BACK_REPLY, id="explain_back"),
        pytest.param(TRANSCRIPT, OFFER_REPLY, id="transcript"),
        pytest.param(ASSISTANT, ASSISTANT_REPLY, id="assistant"),
    ],
)
def test_canned_reply_parses_into_its_purpose_kinds(purpose: str, reply: str) -> None:
    result = parse_reply(reply, LINE_FIELDS[purpose])
    assert result.dropped == 0
    assert result.lines
    assert {line.kind for line in result.lines} <= set(LINE_FIELDS[purpose])


def test_offer_and_reply_lines_carry_their_field_counts() -> None:
    assert LINE_FIELDS[TRANSCRIPT] == {"OFFER": 2}
    assert LINE_FIELDS[ASSISTANT] == {"REPLY": 1, "CHECK": 2}


@pytest.mark.parametrize(
    "prompt",
    [
        pytest.param(build_rewrite_prompt("why do leases expire?"), id="rewrite"),
        pytest.param(build_grade_prompt("q", "ref", "learner"), id="grade"),
        pytest.param(build_explain_back_prompt("my words", ["lease", "expiry"]), id="explain_back"),
        pytest.param(build_transcript_prompt("we talked about leases"), id="transcript"),
        pytest.param(
            build_assistant_prompt(
                AssistantParts("Leases", "what is a lease?", "a lease is timed", ["claim"])
            ),
            id="assistant",
        ),
    ],
)
def test_prompt_holds_line_format_and_never_asks_for_json(prompt: str) -> None:
    assert LINE_FORMAT in prompt
    assert "json" not in prompt.lower()


def test_each_purpose_has_its_own_prompt_version() -> None:
    versions = {
        REWRITE_PROMPT_VERSION,
        GRADE_PROMPT_VERSION,
        EXPLAIN_BACK_PROMPT_VERSION,
        TRANSCRIPT_PROMPT_VERSION,
        ASSISTANT_PROMPT_VERSION,
    }
    assert len(versions) == 5


def test_transcript_prompt_states_offer_format_and_300_char_why_limit() -> None:
    prompt = build_transcript_prompt("we talked about leases")
    assert "OFFER|<concept name>|<why, at most 300 characters>" in prompt
    assert "we talked about leases" in prompt


def test_assistant_prompt_caps_the_selection_and_names_the_anchors() -> None:
    selection = "x" * (SELECTION_CHAR_CAP + 50)
    prompt = build_assistant_prompt(
        AssistantParts("Leases", "why?", selection, ["claim", "expiry"])
    )
    assert "Line format: REPLY|<gap, answer, page or general knowledge, quoted page line>" in prompt
    assert "Page title: Leases" in prompt
    assert "claim; expiry" in prompt
    assert "x" * SELECTION_CHAR_CAP in prompt
    assert "x" * (SELECTION_CHAR_CAP + 1) not in prompt


@pytest.mark.parametrize(
    "purpose",
    [
        pytest.param(TRANSCRIPT, id="transcript"),
        pytest.param(ASSISTANT, id="assistant"),
    ],
)
def test_new_purposes_queue_with_the_tutor_task_class(db: ScratchDatabase, purpose: str) -> None:
    with db.connect() as conn:
        user = _user(conn, "alice")
        job_id = queue_ask(conn, user, TUTOR, purpose, "p", REFS)
        ask = ask_from_job(_job(conn, job_id, user))
        assert ask.task_class == TUTOR
        assert ask.purpose == purpose


def test_transcript_and_assistant_have_dispatch_targets() -> None:
    assert PURPOSE_TARGETS[TRANSCRIPT] == ("kata_core.study.transcripts", "apply_reply")
    assert PURPOSE_TARGETS[ASSISTANT] == ("kata_core.study.assistant_reply", "apply_reply")


def test_explain_back_prompt_names_every_anchor() -> None:
    prompt = build_explain_back_prompt("my words", ["lease", "expiry"])
    assert "lease" in prompt
    assert "expiry" in prompt
