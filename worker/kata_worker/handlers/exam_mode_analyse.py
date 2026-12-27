"""Exam mode lane item: ask the router to analyse one leased exam question, post the analysis, or give it back.

Not a job kind: the loop leases these from the exam-mode analysis lane, not from /jobs/next. The module
defines no KIND, so load_handlers skips it. The question text goes to the model only; no log line carries it.
"""

from __future__ import annotations

import json
import logging
from typing import TYPE_CHECKING, Any

from kata_core.text_fit import split_text

from kata_worker.chunk import request_bytes
from kata_worker.config import worker_config
from kata_worker.reply_lines import optional_text, tagged_lines

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, ExamAnalysisItem
    from kata_worker.providers.router import Router

EXAM_ANALYSE_CLASS = "exam_analyse"


def relay_parts(text: str, system: str) -> list[str]:
    """Parts of an exam text, each request (`system` plus the part) within `[relay] max_chunk_bytes`.

    A part is cut at a blank line, else a line end, else a space, so a question block is not cut in two
    while it fits a part. Raise ValueError when the cap holds no character of the text.
    """
    cap = int(worker_config().get("relay", "max_chunk_bytes"))
    return split_text(text, cap - request_bytes(system, ""))


TOPIC_LINE = "TOPIC"
CONCEPT_LINE = "CONCEPT"
OUTCOME_LINE = "OUTCOME"
SYSTEM_PROMPT = (
    "You analyse one answered exam question for a student. The user message is JSON with question, "
    "choices and picked (the index of the choice the student picked, or null). Reply with one line "
    "TOPIC: <text or null> for the subject the question tests, then one CONCEPT: <short term of at most "
    "five words, never a sentence> line per idea a student must know to answer it, then one OUTCOME: <likely_right, likely_wrong or unsure> line "
    "for the picked choice. Reply with these lines only: no prose, no code fence."
)

log = logging.getLogger(__name__)


def parse_reply(reply: str) -> dict[str, Any]:
    """Read the reply lines: the first TOPIC line gives the topic (None for null or empty), each CONCEPT line
    a concept, and the first non-empty OUTCOME line the outcome, lower-cased.

    Raise TypeError when the reply has no non-empty OUTCOME line. A missing TOPIC line gives a None topic.
    """
    lines = list(tagged_lines(reply))
    topic_bodies = [body for tag, body in lines if tag == TOPIC_LINE]
    topic = optional_text(topic_bodies[0]) if topic_bodies else None
    concepts = [body for tag, body in lines if tag == CONCEPT_LINE and body]
    outcome = next((body.lower() for tag, body in lines if tag == OUTCOME_LINE and body), None)
    if outcome is None:
        raise TypeError("reply has no OUTCOME line")
    return {"topic": topic, "concepts": concepts, "outcome": outcome}


def handle_item(item: ExamAnalysisItem, router: Router, client: CoreClient) -> None:
    """Analyse one leased exam question; post the analysis to its ticket, or give the ticket back on failure."""
    user = json.dumps(
        {"question": item.question, "choices": list(item.choices), "picked": item.picked}
    )
    try:
        routed = router.route(EXAM_ANALYSE_CLASS, SYSTEM_PROMPT, user)
        result = parse_reply(routed.reply)
        client.report_exam_analysis(
            item.ticket, result["topic"], result["concepts"], result["outcome"]
        )
    except Exception as exc:  # noqa: BLE001 - any failure, a core call included, must give this ticket back, not stop the worker
        log.warning("exam analysis ticket %s failed: %s", item.ticket, type(exc).__name__)
        client.fail_exam_analysis(item.ticket)
        return
    log.info("exam analysis ticket %s answered by engine %s", item.ticket, routed.engine)
