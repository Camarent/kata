"""A fake local model server for browser tests: answers /v1/models and /v1/chat/completions.

The add-on probes the model's model list and relays each queued call to its chat endpoint. This fake
runs on 127.0.0.1 through the stub server; with refuse=True it has no route, so every path is a 404.
Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from typing import Any

from browser.stub_core import stub_core

MODEL_NAME = "fake-model"
# The chat answer the fake model returns; the relay posts the raw answer JSON, so this text is in the post.
ANSWER_TEXT = "FAKE ANSWER"
MODELS_PATH = "/v1/models"
CHAT_PATH = "/v1/chat/completions"


@contextmanager
def fake_local_model(*, refuse: bool = False) -> Generator[str]:
    """Serve the fake model for the with-block and yield its base URL (http://127.0.0.1:<port>).

    refuse=True serves no route, so the probe sees an error answer and a relayed call fails.
    """
    routes: dict[str, Any] = {}
    if not refuse:
        routes[MODELS_PATH] = {"data": [{"id": MODEL_NAME}]}
        routes[CHAT_PATH] = {
            "choices": [{"message": {"role": "assistant", "content": ANSWER_TEXT}}]
        }
    with stub_core(routes) as base_url:
        yield base_url
