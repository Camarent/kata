"""Answer grading (L13): exact path, model path through a `study.ask`, the point quote returned.

A recall answer is graded exact when the shared `norm` of the learner answer equals the norm of
the stored answer, or when the stored answer has at most SHORT_ANSWER_MAX_WORDS words and every
stored word appears in the learner answer. Any other answer goes to the model: a `study.ask` job
of purpose `grade` is queued and the result is pending until `apply_reply` writes the attempt.

The ask payload carries the grading context (`question`, `answer`, `mode`, optional `model`)
alongside the standard fields; `apply_reply` reads them back from the job, because the dispatch
signature `(conn, ask, parsed_lines)` has no other channel for them.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

import psycopg

from kata_core.config import Config
from kata_core.graph.normalise import norm
from kata_core.jobs.queue import Job, enqueue, get_job
from kata_core.model_routing import load_routing, resolve_chain
from kata_core.study.asks import GRADE, STUDY_ASK_KIND, STUDY_QUICK, Ask
from kata_core.study.attempts import NewAttempt, write_attempt
from kata_core.study.known import FAILED_ANSWER_REASON, lower_after_failed_answer
from kata_core.study.lines import ParsedLine
from kata_core.study.prompts import GRADE_PROMPT_VERSION, build_grade_prompt
from kata_core.study.scheduler import Verdict

# A stored answer of at most this many words matches when every stored word appears in the answer.
SHORT_ANSWER_MAX_WORDS = 4

GRADER_EXACT = "exact"
GRADER_MODEL = "model"

# Verdict words a GRADE line may carry, mapped to the stored verdict. Any other word is dropped.
VERDICT_BY_WORD: dict[str, Verdict] = {
    "correct": "correct",
    "partial": "partial",
    "wrong": "wrong",
}

DEFAULT_MODE = "daily"


@dataclass(frozen=True, slots=True)
class GradeResult:
    """The outcome of grading one recall answer. `quote` is the point's quote in both paths.

    `status` is "graded" with a verdict and an attempt id on the exact path, or "pending" with
    the ask id on the model path.
    """

    status: Literal["graded", "pending"]
    verdict: Verdict | None
    quote: str
    ask_id: int | None = None
    attempt_id: int | None = None


def grading_model(config: Config) -> str:
    """Return the name of the first tier of the `study_quick` chain (the model that grades first).

    The chain comes from [model_chains] in the host config; no model name is fixed in code.
    Raises RoutingError when the chain is missing or empty.
    """
    return resolve_chain(load_routing(config), STUDY_QUICK)[0].name


def grade_recall(
    conn: psycopg.Connection[Any],
    user_id: int,
    point_id: int,
    answer: str,
    *,
    at: datetime,
    mode: str = DEFAULT_MODE,
    model: str = "",
) -> GradeResult:
    """Grade one recall `answer` on `point_id` for `user_id`.

    The exact path writes the attempt (grader "exact") and returns its verdict; the model path
    queues a `grade` ask and returns pending with the ask id. Every result carries the point's
    quote. `model` is the engine name (see `grading_model`) kept in the ask payload so the written
    attempt records it. Raises ValueError when the point does not exist or `at` is naive.
    """
    if at.tzinfo is None:
        raise ValueError("attempt time must be timezone-aware")
    row = conn.execute(
        "SELECT question, answer, quote, qtype FROM kg_points WHERE id = %s AND merged_into IS NULL",
        (point_id,),
    ).fetchone()
    if row is None:
        raise ValueError(f"point {point_id} does not exist")
    question, stored_answer, quote, qtype = row[0], row[1], row[2], row[3]
    quote = quote or ""
    if is_exact_answer(stored_answer, answer):
        attempt_id = write_attempt(
            conn,
            NewAttempt(
                user_id=user_id,
                point_id=point_id,
                mode=mode,
                qtype=str(qtype),
                verdict="correct",
                grader=GRADER_EXACT,
                at=at,
                asked=str(question),
                answer=answer,
            ),
        )
        return GradeResult(status="graded", verdict="correct", quote=quote, attempt_id=attempt_id)
    ask_id = _queue_grade_ask(
        conn, user_id, point_id, str(question), str(stored_answer), answer, mode, model
    )
    return GradeResult(status="pending", verdict=None, quote=quote, ask_id=ask_id)


def is_exact_answer(stored_answer: str, learner_answer: str) -> bool:
    """True when the stored answer matches the learner answer without a model.

    Exact when the shared norm of both is equal, or when the stored answer has at most
    SHORT_ANSWER_MAX_WORDS words and every stored word appears among the learner's words.
    An empty stored answer never matches.
    """
    stored_norm = norm(stored_answer)
    if not stored_norm:
        return False
    if norm(learner_answer) == stored_norm:
        return True
    words = stored_norm.split()
    if len(words) > SHORT_ANSWER_MAX_WORDS:
        return False
    learner_words = set(norm(learner_answer).split())
    return all(word in learner_words for word in words)


def _queue_grade_ask(
    conn: psycopg.Connection[Any],
    user_id: int,
    point_id: int,
    question: str,
    reference_answer: str,
    learner_answer: str,
    mode: str,
    model: str,
) -> int:
    """Queue the `grade` study ask carrying the grading context in its payload."""
    payload = json.dumps(
        {
            "task_class": STUDY_QUICK,
            "purpose": GRADE,
            "prompt": build_grade_prompt(question, reference_answer, learner_answer),
            "ref_ids": {"point": point_id},
            "question": question,
            "answer": learner_answer,
            "mode": mode,
            "model": model,
        }
    )
    return enqueue(conn, user_id, payload, kind=STUDY_ASK_KIND)


def apply_reply(
    conn: psycopg.Connection[Any],
    ask: Ask,
    parsed_lines: tuple[ParsedLine, ...] | list[ParsedLine],
) -> None:
    """Write the graded attempt from the reply's first GRADE line.

    The verdict word maps through VERDICT_BY_WORD; an unknown word (or no GRADE line at all) is
    dropped and no attempt is written. The attempt is stored with grader "model", the model name
    and prompt version of the grade prompt, and the question and learner answer read back from
    the ask payload. Raises ValueError when `ask` is not a grade ask or its job is gone.
    """
    if ask.purpose != GRADE:
        raise ValueError(f"ask {ask.job_id}: purpose {ask.purpose!r} is not {GRADE!r}")
    grade_line = next((line for line in parsed_lines if line.kind == "GRADE"), None)
    if grade_line is None:
        return
    verdict = VERDICT_BY_WORD.get(grade_line.fields[0])
    if verdict is None:
        return
    reason = grade_line.fields[1]
    context = _grading_context(conn, ask)
    attempt_id = write_attempt(
        conn,
        NewAttempt(
            user_id=ask.user_id,
            point_id=context["point_id"],
            mode=context["mode"],
            qtype=context["qtype"],
            verdict=verdict,
            grader=GRADER_MODEL,
            at=datetime.now(UTC),
            asked=context["question"],
            answer=context["answer"],
            wrong_detail=reason,
            model=context["model"],
            prompt_version=GRADE_PROMPT_VERSION,
        ),
    )
    if verdict == "wrong":
        lower_after_failed_answer(
            conn, ask.user_id, context["concept_id"], FAILED_ANSWER_REASON, attempt_id
        )


def _grading_context(conn: psycopg.Connection[Any], ask: Ask) -> dict[str, Any]:
    """Read the grading context of a grade ask back from its job payload.

    Raises ValueError when the job is missing and TypeError when a context field has the wrong
    type. `model` defaults to "" when the queueing side did not know the engine.
    """
    job: Job | None = get_job(conn, ask.job_id, ask.user_id)
    if job is None or job.kind != STUDY_ASK_KIND:
        raise ValueError(f"study ask job {ask.job_id} not found for user {ask.user_id}")
    payload = json.loads(job.payload)
    if not isinstance(payload, dict):
        raise TypeError(f"study ask job {ask.job_id}: payload must be a JSON object")
    point_id = ask.ref_ids.get("point")
    if point_id is None:
        raise TypeError(f"study ask job {ask.job_id}: ref_ids must carry the point id")
    qtype_row = conn.execute(
        "SELECT qtype, concept_id FROM kg_points WHERE id = %s AND merged_into IS NULL", (point_id,)
    ).fetchone()
    if qtype_row is None:
        raise ValueError(f"point {point_id} does not exist")
    question = payload.get("question", "")
    answer = payload.get("answer", "")
    model = payload.get("model", "")
    mode = payload.get("mode", DEFAULT_MODE)
    if not all(isinstance(value, str) for value in (question, answer, model, mode)):
        raise TypeError(f"study ask job {ask.job_id}: grading context fields must be text")
    return {
        "point_id": point_id,
        "qtype": str(qtype_row[0]),
        "concept_id": int(qtype_row[1]),
        "question": question,
        "answer": answer,
        "model": model,
        "mode": mode,
    }
