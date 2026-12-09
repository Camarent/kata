"""Compatibility for add-ons that predate contract v2.

An old add-on polls `/relay/next` without `format=2` and reads a chat body (`relay.chat`) or an Anthropic
Messages body (`relay.cloud`), and posts its raw model answer back as `answer`. This module renders the
neutral request into the body that add-on reads, and turns its raw answer into a neutral result.

This is the only server module that names the OpenAI chat or Anthropic Messages formats. Phase 4 deletes this file.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from pydantic import ValidationError

from kata_core.relay.contract import (
    NeutralImage,
    NeutralRequest,
    NeutralResult,
    NeutralUsage,
    Target,
)
from kata_core.relay.service import RELAY_CLOUD_KIND, RELAY_KIND

# The Anthropic model the old add-on asked for. Copied from config/kata.example.toml [provider_anthropic] model_name.
COMPAT_CLOUD_MODEL = "claude-haiku-5-5"

TEXT_BLOCK = "text"
IMAGE_BLOCK = "image"
BASE64_SOURCE = "base64"


def render_chat_body(request: NeutralRequest) -> str:
    """The OpenAI chat-completions body of `request`, without a model. `temperature` only when not None."""
    body: dict[str, Any] = {
        "messages": [
            {"role": "system", "content": request.system},
            {"role": "user", "content": request.user},
        ],
        "max_tokens": request.max_tokens,
    }
    if request.temperature is not None:
        body["temperature"] = request.temperature
    return json.dumps(body)


def _image_block(image: NeutralImage) -> dict[str, object]:
    return {
        "type": IMAGE_BLOCK,
        "source": {"type": BASE64_SOURCE, "media_type": image.media_type, "data": image.data},
    }


def render_messages_body(request: NeutralRequest) -> str:
    """The Anthropic Messages body of `request` with COMPAT_CLOUD_MODEL. Images come before the text.

    `temperature` is sent only when not None.
    """
    blocks: list[dict[str, object]] = [_image_block(image) for image in request.images]
    user_content: str | list[dict[str, object]] = (
        [*blocks, {"type": TEXT_BLOCK, "text": request.user}] if blocks else request.user
    )
    body: dict[str, object] = {
        "model": COMPAT_CLOUD_MODEL,
        "max_tokens": request.max_tokens,
        "system": request.system,
        "messages": [{"role": "user", "content": user_content}],
    }
    if request.temperature is not None:
        body["temperature"] = request.temperature
    return json.dumps(body)


def _raw_result(engine: Target, raw: str) -> NeutralResult:
    """An answer no old-format parser reads: the raw text is the result text, with no usage."""
    return NeutralResult(v=2, engine=engine, text=raw, usage=None)


def _normalise_chat(raw: str) -> NeutralResult:
    """Read the text of an OpenAI chat answer; empty content gives empty text."""
    try:
        content = json.loads(raw)["choices"][0]["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError):
        return _raw_result("local", raw)
    if content is None:
        return NeutralResult(v=2, engine="local", text="")
    if not isinstance(content, str):
        return _raw_result("local", raw)
    return NeutralResult(v=2, engine="local", text=content)


def _cloud_usage(body: dict[str, Any]) -> NeutralUsage | None:
    usage = body.get("usage")
    if not isinstance(usage, dict):
        return None
    try:
        return NeutralUsage(
            input_tokens=usage["input_tokens"],
            output_tokens=usage["output_tokens"],
            model=body["model"],
        )
    except (KeyError, ValidationError):
        return None


def _normalise_cloud(raw: str) -> NeutralResult:
    """Join the text blocks of an Anthropic Messages answer and read its usage."""
    try:
        body = json.loads(raw)
        blocks = body["content"]
        texts = [
            block["text"]
            for block in blocks
            if isinstance(block, dict)
            and block.get("type") == TEXT_BLOCK
            and isinstance(block.get("text"), str)
        ]
    except (ValueError, KeyError, TypeError):
        return _raw_result("cloud", raw)
    return NeutralResult(v=2, engine="cloud", text="".join(texts), usage=_cloud_usage(body))


_NORMALISERS: dict[str, Callable[[str], NeutralResult]] = {
    RELAY_KIND: _normalise_chat,
    RELAY_CLOUD_KIND: _normalise_cloud,
}


def normalise_answer(kind: str, raw: str) -> NeutralResult:
    """The neutral result of an old add-on's raw `raw` answer to a call leased under queue `kind`."""
    return _NORMALISERS[kind](raw)
