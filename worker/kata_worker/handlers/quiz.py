"""Job kind `quiz.generate`: ask the router for quiz questions, convert line blocks to the quiz JSON, post the raw reply as the job output, or fail the job."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from kata_worker.block_lines import joined_lines
from kata_worker.core_client import CoreError
from kata_worker.providers.base import failure_detail, reason_code
from kata_worker.reply_lines import BadLine, single_value, strip_label

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "quiz.generate"
QUIZ_CLASS = "quiz_generate"
QUESTION_TAG = "Q"
CHOICE_TAG = "CHOICE"
RIGHT_TAG = "RIGHT"
QUOTE_TAG = "QUOTE"
MIN_CHOICES = 3
MAX_CHOICES = 4

log = logging.getLogger(__name__)


@dataclass
class _Draft:
    """One question block being read line by line; `bad` marks a malformed line."""

    question: str
    choices: list[str] = field(default_factory=list)
    right: list[int] = field(default_factory=list)
    quote: str | None = None
    bad: bool = False


def _apply(draft: _Draft, tag: str, body: str) -> None:
    """Add one tagged line of a block to `draft`; a malformed line marks the block bad."""
    try:
        if tag == CHOICE_TAG:
            draft.choices.append(single_value(body))
        elif tag == RIGHT_TAG:
            value = single_value(body)
            draft.right.append(len(draft.choices))
            draft.choices.append(value)
        elif tag == QUOTE_TAG:
            if draft.quote is not None:
                raise BadLine
            draft.quote = single_value(strip_label(body, "quote"))
    except BadLine:
        draft.bad = True


def _blocks(text: str) -> list[_Draft]:
    """Split the reply into question blocks; a block starts at each `Q:` line."""
    drafts: list[_Draft] = []
    for tag, body in joined_lines(text, (QUESTION_TAG, CHOICE_TAG, RIGHT_TAG, QUOTE_TAG)):
        if tag == QUESTION_TAG:
            try:
                drafts.append(_Draft(question=single_value(body)))
            except BadLine:
                drafts.append(_Draft(question="", bad=True))
        elif drafts:
            _apply(drafts[-1], tag, body)
    return drafts


def _question_of(draft: _Draft) -> dict[str, Any] | None:
    """Return the question dict of a complete block, or None when the block must be dropped."""
    if draft.bad or draft.quote is None or len(draft.right) != 1:
        return None
    if not MIN_CHOICES <= len(draft.choices) <= MAX_CHOICES:
        return None
    return {
        "question": draft.question,
        "choices": list(draft.choices),
        "answer_index": draft.right[0],
        "quote": draft.quote,
    }


def has_question_line(text: str) -> bool:
    """True when the reply has at least one `Q:` line, the line-format reply."""
    return any(tag == QUESTION_TAG for tag, _ in joined_lines(text, (QUESTION_TAG,)))


def lines_to_quiz_json(text: str) -> str:
    """Return the quiz JSON text of a line-format reply; a dropped block is counted in the log, never logged."""
    drafts = _blocks(text)
    questions = [q for q in (_question_of(d) for d in drafts) if q is not None]
    dropped = len(drafts) - len(questions)
    if dropped:
        log.warning(
            "quiz reply: dropped %d of %d question block(s) with a bad line", dropped, len(drafts)
        )
    return json.dumps({"questions": questions})


def reply_for_output(reply: str) -> str:
    """The text to post: the JSON of a line-format reply, or the reply unchanged when it has no `Q:` line."""
    if not has_question_line(reply):
        return reply
    return lines_to_quiz_json(reply)


def read_prompt(payload: str) -> str:
    """Read the `prompt` text core stored in the job payload.

    Raise TypeError when the payload has no text prompt; `json.loads` raises ValueError on text that is not JSON.
    """
    data = json.loads(payload)
    prompt = data.get("prompt") if isinstance(data, dict) else None
    if not isinstance(prompt, str):
        raise TypeError("quiz payload lacks a text prompt")
    return prompt


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Route the quiz prompt for one leased job; post the reply as its output, or fail the job."""
    try:
        routed = router.route(QUIZ_CLASS, "", read_prompt(job.payload))
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or payload failure must fail this job, not stop the worker
        log.warning("job %s failed while generating quiz: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info("job %s quiz reply by engine %s", job.id, routed.engine)
    client.output(job.id, {"raw": reply_for_output(routed.reply)})
