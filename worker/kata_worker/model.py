"""Tag reply helpers for the OpenAI-compatible model: prompt and tag-line parsing.

`strip_fence` lives in json_repair (the shared JSON reply parser) and is re-exported here for the handlers.
"""

from __future__ import annotations

from kata_worker.json_repair import strip_fence as strip_fence
from kata_worker.reply_lines import PIPE, BadLine, require_fields, tagged_lines

SYSTEM_PROMPT = (
    "You tag one block of text from a web page. Reply with one line only: TAG: <category> | <topic>. "
    "The category is a short label; the topic is a short phrase naming what the text covers. "
    "Write both in the language of the page text."
)
TAG_LINE = "TAG"


class ModelError(ValueError):
    """The model call failed: bad status, timeout, unreadable reply or no well-formed tag line."""


def tag_fields(reply: str) -> tuple[str, str]:
    """Return (category, topic) from the first well-formed `TAG: category | topic` line of the reply.

    Raise ModelError when the reply has no such line.
    """
    for tag, body in tagged_lines(reply):
        if tag != TAG_LINE:
            continue
        try:
            category, topic = require_fields(body, 2, PIPE)
        except BadLine:
            continue
        return category, topic
    raise ModelError("model reply has no well-formed TAG line")
