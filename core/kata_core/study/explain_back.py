"""Explain back (5a): the learner explains a concept in their own words; the model marks each of its points.

`queue_explain_back` builds the prompt from the concept's visible points, labelled 1..n with the core
points first, and from related concepts (`anchors`). The output hook calls `apply_reply` with the parsed
reply lines: it writes one concept-level attempt (through `record_answer`), one attempt per missed or
wrong point, and sets the known state to learning. A wrong concept verdict on a known concept keeps
it known and opens a lower question instead. `read_outcome` gives the API the result and the
follow-up question about the first missed core point.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import psycopg

from kata_core.graph.reads import concept_detail
from kata_core.jobs.queue import get_job
from kata_core.study.asks import (
    EXPLAIN_BACK,
    TUTOR,
    Ask,
    AskStatus,
    ask_from_job,
    queue_ask,
    read_ask,
)
from kata_core.storage.learning_record import Evidence, record_evidence
from kata_core.study.answers import record_answer
from kata_core.study.attempts import NewAttempt, write_attempt
from kata_core.study.connections import KIND_RANK, Edge, KnownState, anchors
from kata_core.study.known import (
    CONFIDENCE_RANK,
    KNOWN_STATE,
    LEARNING_STATE,
    known_for_user,
)
from kata_core.study.lines import ParsedLine, parse_reply
from kata_core.study.misconceptions import DEFAULT_RETEST_DAYS
from kata_core.study.prompts import (
    EXPLAIN_BACK_PROMPT_VERSION,
    LINE_FIELDS,
    build_explain_back_prompt,
)
from kata_core.study.scheduler import Verdict
from kata_core.study.settings import study_setting_int

# Keys of the ask's ref_ids besides the point labels: the canonical concept id and how many of the
# labelled points are core (labels 1..core_count are core, the rest detail).
CONCEPT_KEY = "concept"
CORE_COUNT_KEY = "core_count"
# [study].misconception_retest_days: the gap before a misconception is retested, read by apply_reply.
RETEST_DAYS_KEY = "misconception_retest_days"


def _retest_days() -> int:
    """Return [study].misconception_retest_days, or the default when the config lacks the key.

    A key that is present is taken as loaded: a bad value raises ConfigError to the caller.
    """
    return study_setting_int(RETEST_DAYS_KEY, DEFAULT_RETEST_DAYS)


COVERED = "COVERED"
MISSED = "MISSED"
WRONG = "WRONG"
ASK = "ASK"

CORE_PRIORITY = "core"
EXPLAIN_QTYPE = "explain"
EXPLAIN_GRADER = "model"
EXPLAIN_REASON = "explain_back"
EXPLAIN_CONFIDENCE = "provisional"

WRONG_MISSING = "missing"
WRONG_FACT = "wrong_fact"


@dataclass(frozen=True, slots=True)
class WrongPoint:
    """A point the explanation states incorrectly, with the model's note on what is wrong."""

    point_id: int
    detail: str


@dataclass(frozen=True, slots=True)
class ExplainResult:
    """The model marks per point id, in reply order. `core` holds the core point ids of the ask."""

    covered: tuple[int, ...]
    missed: tuple[int, ...]
    wrong: tuple[WrongPoint, ...]
    asks: Mapping[int, str]
    core: frozenset[int]

    @property
    def marked(self) -> bool:
        """True when the reply marked at least one point; a reply without marks writes nothing."""
        return bool(self.covered or self.missed or self.wrong)


@dataclass(frozen=True, slots=True)
class FollowUp:
    """The question that asks about one missed core point."""

    point_id: int
    question: str


@dataclass(frozen=True, slots=True)
class ExplainOutcome:
    """An explain back ask as the API reads it. `result` and `follow_up` are set once answered."""

    job_id: int
    status: AskStatus
    result: ExplainResult | None
    follow_up: FollowUp | None


def _utc_now() -> datetime:
    return datetime.now(UTC)


def read_result(lines: Sequence[ParsedLine], ref_ids: Mapping[str, int]) -> ExplainResult:
    """Sort the reply lines into marks per point id.

    A label that is not a point of `ref_ids` is dropped. A point with several status lines keeps the
    first one; its ASK line is kept separately.
    """
    point_ids = {label: point_id for label, point_id in ref_ids.items() if label.isdigit()}
    core_count = ref_ids.get(CORE_COUNT_KEY, 0)
    core = frozenset(point_id for label, point_id in point_ids.items() if int(label) <= core_count)
    status: dict[int, ParsedLine] = {}
    asks: dict[int, str] = {}
    for line in lines:
        point_id = point_ids.get(line.fields[0])
        if point_id is None:
            continue
        if line.kind == ASK:
            asks.setdefault(point_id, line.fields[1])
        else:
            status.setdefault(point_id, line)
    return ExplainResult(
        covered=tuple(pid for pid, line in status.items() if line.kind == COVERED),
        missed=tuple(pid for pid, line in status.items() if line.kind == MISSED),
        wrong=tuple(
            WrongPoint(point_id=pid, detail=line.fields[1])
            for pid, line in status.items()
            if line.kind == WRONG
        ),
        asks=asks,
        core=core,
    )


def concept_verdict(result: ExplainResult) -> Verdict:
    """`correct` when every core point is covered and none is wrong; `wrong` when no point is covered.

    Anything in between is `partial`.
    """
    covered = set(result.covered)
    if not covered:
        return "wrong"
    if result.core <= covered and not result.wrong:
        return "correct"
    return "partial"


def queue_explain_back(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    explanation: str,
) -> int:
    """Queue the explain back prompt for `concept_id` and return the job id.

    Raises LookupError when the concept is not visible to `user_id`, ValueError when it has no
    visible points to compare against.
    """
    detail = concept_detail(conn, user_id, concept_id)
    if detail is None:
        raise LookupError(f"concept {concept_id} is not visible to user {user_id}")
    points = detail["points"]
    if not points:
        raise ValueError(f"concept {concept_id} has no visible points to explain back")
    refs: dict[str, int] = {
        CONCEPT_KEY: detail["id"],
        CORE_COUNT_KEY: sum(1 for point in points if point["priority"] == CORE_PRIORITY),
    }
    labelled: list[tuple[str, str]] = []
    for index, point in enumerate(points, start=1):
        label = str(index)
        refs[label] = point["id"]
        labelled.append((label, f"{point['question']} Answer: {point['answer']}"))
    prompt = build_explain_back_prompt(explanation, anchor_names(conn, user_id, detail), labelled)
    return queue_ask(conn, user_id, TUTOR, EXPLAIN_BACK, prompt, refs, answer=explanation)


def anchor_names(
    conn: psycopg.Connection[Any], user_id: int, detail: Mapping[str, Any]
) -> list[str]:
    """Names of the known concepts that best support this concept, from its direct edges only.

    `detail` is the concept_detail of the target concept the caller already loaded.
    """
    target = detail["id"]
    names = {str(edge["concept_id"]): edge["name"] for edge in detail["edges"]}
    edges = [
        Edge(source=str(edge["concept_id"]), target=str(target), kind=edge["kind"])
        if edge["direction"] == "in"
        else Edge(source=str(target), target=str(edge["concept_id"]), kind=edge["kind"])
        for edge in detail["edges"]
        if edge["kind"] in KIND_RANK
    ]
    # connections ranks by a state name from STATE_RANK; the known confidence names are those.
    known = [
        KnownState(
            concept=str(item.concept_id),
            state=item.confidence,
            confidence=float(CONFIDENCE_RANK[item.confidence]),
        )
        for item in known_for_user(conn, user_id)
        if item.state == KNOWN_STATE and item.concept_id != target
    ]
    return [names[pid] for pid in anchors(str(target), edges, known) if pid in names]


def apply_reply(
    conn: psycopg.Connection[Any],
    ask: Ask,
    parsed_lines: Sequence[ParsedLine],
    now: Callable[[], datetime] = _utc_now,
) -> None:
    """Write the attempts of one explain back reply and set the concept's state.

    A reply with no COVERED, MISSED or WRONG line writes nothing. Each attempt is timed by `now()`.
    The concept attempt goes through `record_answer` with the explanation as its answer. A wrong
    verdict on a Known concept keeps it Known and opens a lower question; otherwise the concept
    moves to learning. Each missed or wrong point is one plain attempt.
    The retest gap comes from [study].misconception_retest_days in the process config.
    """
    result = read_result(parsed_lines, ask.ref_ids)
    if not result.marked:
        return
    concept_id = ask.ref_ids[CONCEPT_KEY]
    at = now()
    retest_days = _retest_days()
    verdict = concept_verdict(result)
    recorded = record_answer(
        conn,
        _attempt(ask, at, concept_id, verdict=verdict, answer=ask.answer),
        EXPLAIN_BACK,
        retest_days=retest_days,
    )
    if verdict != "wrong" or recorded.state != KNOWN_STATE:
        record_evidence(
            conn,
            ask.user_id,
            concept_id,
            Evidence(
                kind=EXPLAIN_REASON,
                outcome=verdict,
                state=LEARNING_STATE,
                confidence=EXPLAIN_CONFIDENCE,
                attempt_id=recorded.attempt_id,
                at=at,
            ),
        )
    for point_id in result.missed:
        write_attempt(
            conn,
            _attempt(
                ask,
                at,
                concept_id,
                point_id=point_id,
                verdict="wrong",
                wrong_kind=WRONG_MISSING,
            ),
            retest_days=retest_days,
        )
    for mark in result.wrong:
        write_attempt(
            conn,
            _attempt(
                ask,
                at,
                concept_id,
                point_id=mark.point_id,
                verdict="wrong",
                wrong_kind=WRONG_FACT,
                wrong_detail=mark.detail,
            ),
            retest_days=retest_days,
        )


def _attempt(
    ask: Ask,
    at: datetime,
    concept_id: int,
    *,
    verdict: Verdict,
    point_id: int | None = None,
    wrong_kind: str | None = None,
    wrong_detail: str = "",
    answer: str = "",
) -> NewAttempt:
    return NewAttempt(
        user_id=ask.user_id,
        mode=EXPLAIN_BACK,
        qtype=EXPLAIN_QTYPE,
        verdict=verdict,
        grader=EXPLAIN_GRADER,
        at=at,
        point_id=point_id,
        concept_id=concept_id,
        wrong_kind=wrong_kind,
        wrong_detail=wrong_detail,
        prompt_version=EXPLAIN_BACK_PROMPT_VERSION,
        answer=answer,
    )


def read_outcome(conn: psycopg.Connection[Any], job_id: int, user_id: int) -> ExplainOutcome | None:
    """Return the outcome of an explain back ask for `user_id`; None for another user's, a missing or a non-explain ask."""
    state = read_ask(conn, job_id, user_id)
    job = get_job(conn, job_id, user_id)
    if state is None or job is None:
        return None
    ask = ask_from_job(job)
    if ask.purpose != EXPLAIN_BACK:
        return None
    if state.status != "answered":
        return ExplainOutcome(job_id, state.status, None, None)
    raw = state.output.get("raw") if state.output is not None else None
    lines = parse_reply(raw, LINE_FIELDS[EXPLAIN_BACK]).lines if isinstance(raw, str) else ()
    result = read_result(lines, ask.ref_ids)
    return ExplainOutcome(job_id, "answered", result, _follow_up(result))


def _follow_up(result: ExplainResult) -> FollowUp | None:
    """The ASK question for the first missed core point, or None when the model gave none."""
    first = next((pid for pid in result.missed if pid in result.core), None)
    if first is None or first not in result.asks:
        return None
    return FollowUp(point_id=first, question=result.asks[first])
