"""Exam mode page item: ask the router to read one exam page into questions, post them, or give the page back.

Not a job kind: the loop leases page items from the exam-mode analysis lane, not from /jobs/next. The module
defines no KIND, so load_handlers skips it. The page text goes to the model only; no log line carries it.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from kata_worker.block_lines import is_none_line, joined_lines
from kata_worker.handlers.exam_mode_analyse import EXAM_ANALYSE_CLASS, relay_parts

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, ExamAnalysisItem
    from kata_worker.providers.router import Router

Q_LINE = "Q"
CHOICE_LINE = "CHOICE"
PICKED_LINE = "PICKED"
SYSTEM_PROMPT = (
    "You read one exam page for a student. For each question on the page, in order, reply with one "
    "Q: <question> line, then one line per choice in order: CHOICE: <text>, or PICKED: <text> for the "
    "choice the student picked. A page with no question: reply with the single line NONE. "
    "Reply with these lines only: no prose, no code fence."
)

log = logging.getLogger(__name__)


def _finish(question: str, rows: list[tuple[str, str]]) -> dict[str, Any] | None:
    """Return the question from its (tag, body) choice rows, or None when malformed: no text, an empty
    choice, or two PICKED rows."""
    choices = [body for _, body in rows]
    picks = [index for index, (tag, _) in enumerate(rows) if tag == PICKED_LINE]
    if not question or "" in choices or len(picks) > 1:
        return None
    return {"question": question, "choices": choices, "picked": picks[0] if picks else None}


def parse_page_reply(reply: str) -> list[dict[str, Any]]:
    """Read the reply lines: each Q line starts a question, each CHOICE or PICKED line after it a choice.

    picked is the position of the PICKED line among the choices, or None. A malformed question is dropped
    and counted in one log line with no page text. Raise TypeError when the reply has no Q line and no
    NONE line; a NONE reply gives no questions.
    """
    blocks: list[tuple[str, list[tuple[str, str]]]] = []
    for tag, body in joined_lines(reply, (Q_LINE, CHOICE_LINE, PICKED_LINE)):
        if tag == Q_LINE:
            blocks.append((body, []))
        elif blocks:
            blocks[-1][1].append((tag, body))
    none_seen = any(is_none_line(raw) for raw in reply.splitlines())
    if not blocks and not none_seen:
        raise TypeError("reply has no Q line and no NONE line")
    questions = [
        parsed for parsed in (_finish(q, rows) for q, rows in blocks) if parsed is not None
    ]
    dropped = len(blocks) - len(questions)
    if dropped:
        log.warning("dropped %d malformed question(s) from an exam page reply", dropped)
    return questions


def handle_page(item: ExamAnalysisItem, router: Router, client: CoreClient) -> None:
    """Read one leased exam page in parts, in order; post all its questions to its ticket once, or give the ticket back on failure.

    One failed part fails the whole page: no half exam is stored.
    """
    engine = ""
    try:
        questions: list[dict[str, Any]] = []
        for index, part in enumerate(relay_parts(item.question, SYSTEM_PROMPT)):
            if index:
                client.renew_exam_item(item.ticket)  # the parts so far may have used up the lease
            routed = router.route(EXAM_ANALYSE_CLASS, SYSTEM_PROMPT, part)
            questions.extend(parse_page_reply(routed.reply))
            engine = routed.engine
        client.report_exam_page(item.ticket, questions)
    except Exception as exc:  # noqa: BLE001 - any failure, a core call included, must give this ticket back, not stop the worker
        log.warning("exam page ticket %s failed: %s", item.ticket, type(exc).__name__)
        client.fail_exam_analysis(item.ticket)
        return
    log.info("exam page ticket %s read by engine %s", item.ticket, engine)
