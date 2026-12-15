"""Exam mode page item: ask the router to read one exam page into questions, post them, or give the page back.

Not a job kind: the loop leases page items from the exam-mode analysis lane, not from /jobs/next. The module
defines no KIND, so load_handlers skips it. The page text goes to the model only; no log line carries it.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from kata_worker.handlers.exam_mode_analyse import EXAM_ANALYSE_CLASS
from kata_worker.json_repair import parse_model_json

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, ExamAnalysisItem
    from kata_worker.providers.router import Router

SYSTEM_PROMPT = (
    "You read one exam page for a student. The user message is the page text. Reply with one JSON "
    'object only, shaped as {"questions": [{"question": <text>, "choices": [<text>], "picked": <index or null>}]}. '
    "List every question on the page in order; picked is the index of the choice the student picked, or null. "
    "Do not wrap the JSON in a code fence."
)

log = logging.getLogger(__name__)


def parse_page_reply(reply: str) -> list[dict[str, Any]]:
    """Read the model reply: an object whose `questions` list holds text `question`, text `choices`, `picked`.

    Raise TypeError on another shape; ReplyJsonError (a ValueError) on text that is not JSON, even after
    missing closers are added. A code fence around the reply is dropped first.
    """
    data, _ = parse_model_json(reply)
    if not isinstance(data, dict):
        raise TypeError("reply is not a JSON object")
    questions = data.get("questions")
    if not isinstance(questions, list):
        raise TypeError("questions is not a list")
    return [_parse_question(raw) for raw in questions]


def _parse_question(raw: object) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise TypeError("question is not a JSON object")
    question = raw.get("question")
    if not isinstance(question, str):
        raise TypeError("question is not text")
    choices = raw.get("choices")
    if not isinstance(choices, list) or not all(isinstance(choice, str) for choice in choices):
        raise TypeError("choices is not a list of text")
    picked = raw.get("picked")
    if picked is not None and (not isinstance(picked, int) or isinstance(picked, bool)):
        raise TypeError("picked is neither an index nor null")
    return {"question": question, "choices": choices, "picked": picked}


def handle_page(item: ExamAnalysisItem, router: Router, client: CoreClient) -> None:
    """Read one leased exam page; post its questions to its ticket, or give the ticket back on failure."""
    try:
        routed = router.route(EXAM_ANALYSE_CLASS, SYSTEM_PROMPT, item.question)
        questions = parse_page_reply(routed.reply)
        client.report_exam_page(item.ticket, questions)
    except Exception as exc:  # noqa: BLE001 - any failure, a core call included, must give this ticket back, not stop the worker
        log.warning("exam page ticket %s failed: %s", item.ticket, type(exc).__name__)
        client.fail_exam_analysis(item.ticket)
        return
    log.info("exam page ticket %s read by engine %s", item.ticket, routed.engine)
