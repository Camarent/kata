"""Tag reply helpers for the OpenAI-compatible model: prompt and tag-field parsing.

`strip_fence` lives in json_repair (the shared JSON reply parser) and is re-exported here for the handlers.
"""

from __future__ import annotations

from typing import Any

from kata_worker.json_repair import ReplyJsonError, parse_model_json
from kata_worker.json_repair import strip_fence as strip_fence

SYSTEM_PROMPT = (
    "You tag one block of text from a web page. Reply with only a JSON object with two string "
    'fields: "category" (a short label) and "topic" (a short phrase naming what the text covers). '
    "Write the category and topic in the language of the page text."
)


class ModelError(ValueError):
    """The model call failed: bad status, timeout, unreadable reply or empty tag fields."""


def tag_fields(fields: Any) -> tuple[str, str]:
    """Return (category, topic) from decoded tag JSON; raise ModelError when the shape is unusable."""
    if not isinstance(fields, dict):
        raise ModelError("model reply is not a JSON object")
    category = fields.get("category")
    topic = fields.get("topic")
    if not isinstance(category, str) or not category.strip():
        raise ModelError("model reply has no category")
    if not isinstance(topic, str) or not topic.strip():
        raise ModelError("model reply has no topic")
    return category.strip(), topic.strip()


def parse_tag(reply: str) -> tuple[str, str]:
    """Return (category, topic) from a JSON tag reply; raise ModelError when the reply is unusable."""
    try:
        fields, _repaired = parse_model_json(reply)
    except ReplyJsonError as exc:
        raise ModelError("model reply is not JSON") from exc
    return tag_fields(fields)
