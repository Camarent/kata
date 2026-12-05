"""Add-on cloud provider: one Anthropic Messages call answered with the user's own add-on key.

Cloud provider: the text of the call leaves the machine, through the add-on. The worker never holds
the key: the add-on calls Anthropic with the user's key and posts the raw Messages body back as the
relay answer. Built only by build_addon_cloud, which wraps it in the guard. No server-side cap:
the usage the add-on reports is recorded as advisory.
"""

from __future__ import annotations

import base64
import json
import time
from collections.abc import Callable, Sequence
from typing import Protocol

from kata_core.config import Config
from kata_core.jobs.failure import FailureCode

from kata_worker.core_client import CoreError, RelayCallState
from kata_worker.providers.anthropic import (
    BASE64_SOURCE,
    IMAGE_BLOCK,
    MAX_TOKENS_KEY,
    SECTION,
    TEXT_BLOCK,
    body_text,
    body_usage,
    messages_payload,
)
from kata_worker.providers.base import (
    Completion,
    ImageInput,
    Provider,
    ProviderError,
    ProviderUnreachable,
    TokenUsage,
    vision_flag,
)
from kata_worker.providers.cost import LogSink
from kata_worker.providers.guard import AuditSink, guarded
from kata_worker.providers.relay import (
    FAILED_MESSAGE,
    NO_USER_MESSAGE,
    RELAY_SECTION,
    TIMEOUT_KEY,
    UNREACHABLE_MESSAGE,
    await_relay_answer,
)
from kata_worker.user_context import get_job_user

ADDON_SECTION = "provider_anthropic_addon"
CLOUD_KIND = "relay.cloud"
NO_KEY_REASON = "no_key"
AUTH_REASON = "auth"
NO_CLOUD_KEY_CODE: FailureCode = "no_cloud_key"
NO_CLOUD_KEY_MESSAGE = "No Anthropic key: add yours in the add-on under Settings, Cloud key."
AUTH_MESSAGE = "Anthropic rejected the key: check it in the add-on under Settings, Cloud key."
UNREADABLE_MESSAGE = "anthropic reply from the add-on is not a Messages body"
USAGE_NOT_RECORDED_MESSAGE = "add-on token usage not recorded: the core refused it"


class AddonClient(Protocol):
    """The core calls the add-on cloud needs: the cloud relay kind, its polls, and usage."""

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int: ...

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState: ...

    def relay_presence_checked(self, user_id: int, kind: str) -> bool: ...

    def record_addon_usage(self, model: str, usage: TokenUsage) -> None: ...


def _cloud_failure(state: RelayCallState) -> ProviderError:
    """The error for a failed cloud call: a missing or rejected key each get their own message."""
    if state.reason == NO_KEY_REASON:
        return ProviderError(NO_CLOUD_KEY_MESSAGE, code=NO_CLOUD_KEY_CODE)
    if state.reason == AUTH_REASON:
        return ProviderError(AUTH_MESSAGE, code="model_error")
    return ProviderError(FAILED_MESSAGE, code="model_error")


def _parse_body(answer: str) -> object:
    """The add-on answer as a parsed JSON body; ProviderError when it is not JSON."""
    try:
        return json.loads(answer)
    except ValueError as exc:
        raise ProviderError(UNREADABLE_MESSAGE, code="model_error") from exc


def _body_model(body: object, configured: str) -> str:
    """The model the add-on reports in the body; the configured model when it reports none."""
    reported = body.get("model") if isinstance(body, dict) else None
    return reported if isinstance(reported, str) and reported else configured


class AddonCloudProvider:
    """Completion through the add-on's Anthropic key over the relay; cloud, text and images."""

    name = "anthropic_addon"
    is_cloud = True

    def __init__(
        self,
        config: Config,
        client: AddonClient,
        log: LogSink,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._model_name = str(config.get(SECTION, "model_name"))
        self.model_name = self._model_name
        self.vision = vision_flag(config, SECTION, self._model_name)
        self._max_tokens = int(config.get(SECTION, MAX_TOKENS_KEY))
        self._timeout = float(config.get(RELAY_SECTION, TIMEOUT_KEY))
        self._client = client
        self._log = log
        self._clock = clock
        self._sleep = sleep

    def complete(self, system: str, user: str, temperature: float | None = None) -> str:
        """Return the reply text for one system and one user message; raise ProviderError on failure."""
        return self.complete_with_usage(system, user, temperature).text

    def complete_with_usage(
        self, system: str, user: str, temperature: float | None = None
    ) -> Completion:
        """Return the reply text and the usage the add-on reported; raise ProviderError on failure."""
        return self._send(system, user, temperature)

    def complete_vision(
        self,
        system: str,
        user: str,
        images: Sequence[ImageInput],
        temperature: float | None = None,
    ) -> Completion:
        """Return the reply for one user message with the images before its text; raise ProviderError on failure."""
        blocks: list[dict[str, object]] = [
            {
                "type": IMAGE_BLOCK,
                "source": {
                    "type": BASE64_SOURCE,
                    "media_type": media_type,
                    "data": base64.b64encode(data).decode("ascii"),
                },
            }
            for media_type, data in images
        ]
        blocks.append({"type": TEXT_BLOCK, "text": user})
        return self._send(system, blocks, temperature)

    def _send(
        self,
        system: str,
        user_content: str | list[dict[str, object]],
        temperature: float | None,
    ) -> Completion:
        """Queue one Messages request on the cloud relay kind, poll it, and read the body it answers with."""
        user_id = get_job_user()
        if user_id is None:
            raise ProviderError(NO_USER_MESSAGE)
        try:
            present = self._client.relay_presence_checked(user_id, CLOUD_KIND)
        except CoreError as exc:
            raise ProviderUnreachable(UNREACHABLE_MESSAGE, code="relay_offline") from exc
        if not present:
            raise ProviderError(NO_CLOUD_KEY_MESSAGE, code=NO_CLOUD_KEY_CODE)
        request = json.dumps(
            messages_payload(self._model_name, self._max_tokens, system, user_content, temperature)
        )
        answer = await_relay_answer(
            lambda: self._client.enqueue_relay_call(user_id, request, CLOUD_KIND),
            self._client,
            user_id,
            timeout=self._timeout,
            failure=_cloud_failure,
            clock=self._clock,
            sleep=self._sleep,
        )
        body = _parse_body(answer)
        usage = body_usage(body)
        if usage is not None:
            self._record_usage(body, usage)
        return Completion(text=body_text(body), usage=usage)

    def _record_usage(self, body: object, usage: TokenUsage) -> None:
        """Record the add-on usage on the core; a refusal is logged and never fails the reply."""
        try:
            self._client.record_addon_usage(_body_model(body, self._model_name), usage)
        except CoreError:
            self._log(USAGE_NOT_RECORDED_MESSAGE)


def build_addon_cloud(
    config: Config,
    client: AddonClient | None,
    audit: AuditSink,
    log: LogSink,
) -> Provider | None:
    """The add-on cloud provider as the router uses it: guarded(inner). None without a client or section.

    The guard runs before the relay call, so a blocked text is never queued for the add-on.
    """
    if client is None or ADDON_SECTION not in config.sections:
        return None
    return guarded(AddonCloudProvider(config, client, log), audit)
