"""Local provider: one completion through the OpenAI-compatible endpoint named in the [model] config.

Reuses the reply parsing and the chat path of kata_worker.model; text stays on the machine.
`[model] reasoning_effort` is sent only when set; an empty value omits the field (the model default).
"""

from __future__ import annotations

import base64
from collections.abc import Sequence

import httpx
from kata_core.config import Config

from kata_worker.model import CHAT_PATH, ModelError, reply_content
from kata_worker.providers.base import (
    FINISH_LENGTH,
    Completion,
    ImageInput,
    ProviderError,
    ProviderUnreachable,
    finish_reason,
    raise_if_cut_off,
    vision_flag,
)

SECTION = "provider_local"
REASONING_KEY = "reasoning_effort"
OLLAMA_IMAGES_KEY = "images"
REASONING_ADVICE = "raise max_tokens or set [model] reasoning_effort"


class LocalProvider:
    """Completion against a local OpenAI-compatible runtime; never cloud."""

    name = "local"
    is_cloud = False

    def __init__(self, config: Config, *, transport: httpx.BaseTransport | None = None) -> None:
        self._base_url = str(config.get("model", "base_url"))
        self._model_name = str(config.get("model", "model_name"))
        self.vision = vision_flag(config, SECTION, self._model_name)
        self.model_name = self._model_name
        self._timeout = float(config.get("model", "timeout_seconds"))
        self._connect_timeout = float(config.get("model", "connect_timeout_seconds"))
        self._reasoning_effort = str(config.get("model", REASONING_KEY))
        self._transport = transport

    def complete(self, system: str, user: str, temperature: float | None = None) -> str:
        """Return the reply text for one system and one user message; raise ProviderError on failure."""
        return self._send(system, {"role": "user", "content": user}, temperature)

    def complete_vision(
        self,
        system: str,
        user: str,
        images: Sequence[ImageInput],
        temperature: float | None = None,
    ) -> Completion:
        """Return the reply for one user message with the images attached; raise ProviderError on failure."""
        encoded = [base64.b64encode(data).decode("ascii") for _media_type, data in images]
        text = self._send(
            system,
            {"role": "user", "content": user, OLLAMA_IMAGES_KEY: encoded},
            temperature,
        )
        return Completion(text=text, usage=None)

    def _send(
        self, system: str, user_message: dict[str, object], temperature: float | None = None
    ) -> str:
        """POST one chat request with the system message and `user_message`; raise ProviderError on failure."""
        payload: dict[str, object] = {
            "model": self._model_name,
            "messages": [
                {"role": "system", "content": system},
                user_message,
            ],
        }
        if temperature is not None:
            payload["temperature"] = temperature
        if self._reasoning_effort:
            payload[REASONING_KEY] = self._reasoning_effort
        url = f"{self._base_url.rstrip('/')}{CHAT_PATH}"
        timeout = httpx.Timeout(self._timeout, connect=self._connect_timeout)
        try:
            with httpx.Client(timeout=timeout, transport=self._transport) as client:
                response = client.post(url, json=payload)
        except httpx.TimeoutException as exc:
            raise ProviderUnreachable(f"model timed out after {self._timeout}s") from exc
        except httpx.ConnectError as exc:
            raise ProviderUnreachable(f"model not reachable at {self._base_url}: {exc}") from exc
        except httpx.HTTPError as exc:
            raise ProviderError(f"model request failed: {exc}") from exc
        if response.status_code != httpx.codes.OK:
            raise ProviderError(f"model returned status {response.status_code}")
        try:
            reply = reply_content(response)
        except ModelError as exc:
            raise ProviderError(str(exc)) from exc
        raise_if_cut_off(
            reply,
            finish_reason(response),
            provider="model",
            field="finish_reason",
            cut_value=FINISH_LENGTH,
            advice=REASONING_ADVICE,
            empty_only=True,
        )
        return reply
