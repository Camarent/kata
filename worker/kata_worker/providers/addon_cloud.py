"""Add-on cloud provider: one completion answered by the cloud engine with the user's own add-on key.

Cloud provider: the text of the call leaves the machine, through the add-on. The worker never holds
the key and names no model: it queues a neutral request with target cloud, and the add-on's cloud
engine answers with a neutral result. Built only by build_addon_cloud, which wraps it in the guard.
The usage the engine reports rides on the result and is advisory.
"""

from __future__ import annotations

import base64
import time
from collections.abc import Callable, Sequence
from typing import Protocol

from kata_core.config import Config
from kata_core.jobs.failure import FailureCode
from kata_core.relay.contract import NeutralImage, NeutralResult, Target

from kata_worker.core_client import CoreError, RelayCallState
from kata_worker.providers.anthropic import MAX_TOKENS_KEY, SECTION
from kata_worker.providers.base import (
    Completion,
    ImageInput,
    Provider,
    ProviderError,
    ProviderUnreachable,
    TokenUsage,
    vision_flag,
)
from kata_worker.providers.guard import AuditSink, guarded
from kata_worker.providers.relay import (
    FAILED_MESSAGE,
    NO_USER_MESSAGE,
    RELAY_SECTION,
    TIMEOUT_KEY,
    UNREACHABLE_MESSAGE,
    await_relay_answer,
    _engine_failure,
    neutral_request,
    neutral_result,
    result_text,
)
from kata_worker.user_context import get_job_user

ADDON_SECTION = "provider_anthropic_addon"
CLOUD_KIND = "relay.cloud"
CLOUD_TARGET: Target = "cloud"
NO_KEY_REASON = "no_key"
AUTH_REASON = "auth"
NO_CLOUD_KEY_CODE: FailureCode = "no_cloud_key"
NO_CLOUD_KEY_MESSAGE = "No Anthropic key: add yours in the add-on under Settings, Cloud key."
AUTH_MESSAGE = "Anthropic rejected the key: check it in the add-on under Settings, Cloud key."


class AddonClient(Protocol):
    """The core calls the add-on cloud needs: the cloud relay kind and its polls."""

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int: ...

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState: ...

    def relay_presence_checked(self, user_id: int, kind: str) -> bool: ...


def _cloud_failure(state: RelayCallState) -> ProviderError:
    """The error for a failed cloud call: an engine failure, a missing or rejected key each get their own message."""
    engine = _engine_failure(state)
    if engine is not None:
        return engine
    if state.reason == NO_KEY_REASON:
        return ProviderError(NO_CLOUD_KEY_MESSAGE, code=NO_CLOUD_KEY_CODE)
    if state.reason == AUTH_REASON:
        return ProviderError(AUTH_MESSAGE, code="model_error")
    return ProviderError(FAILED_MESSAGE, code="model_error")


def _usage(result: NeutralResult) -> TokenUsage | None:
    """The token counts the engine reported on the result; None when it reported none.

    The model name is not carried: TokenUsage has no model slot. Core records the model it used.
    """
    if result.usage is None:
        return None
    return TokenUsage(
        input_tokens=result.usage.input_tokens, output_tokens=result.usage.output_tokens
    )


class AddonCloudProvider:
    """Completion through the add-on's cloud engine over the relay; cloud, text and images."""

    name = "anthropic_addon"
    is_cloud = True

    def __init__(
        self,
        config: Config,
        client: AddonClient,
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
        self._clock = clock
        self._sleep = sleep

    def complete(self, system: str, user: str, temperature: float | None = None) -> str:
        """Return the reply text for one system and one user message; raise ProviderError on failure."""
        return self.complete_with_usage(system, user, temperature).text

    def complete_with_usage(
        self, system: str, user: str, temperature: float | None = None
    ) -> Completion:
        """Return the reply text and the usage the engine reported; raise ProviderError on failure."""
        return self._send(system, user, (), temperature)

    def complete_vision(
        self,
        system: str,
        user: str,
        images: Sequence[ImageInput],
        temperature: float | None = None,
    ) -> Completion:
        """Return the reply for one user message with the images; raise ProviderError on failure."""
        neutral_images = [
            NeutralImage(media_type=media_type, data=base64.b64encode(data).decode("ascii"))
            for media_type, data in images
        ]
        return self._send(system, user, neutral_images, temperature)

    def _send(
        self,
        system: str,
        user: str,
        images: Sequence[NeutralImage],
        temperature: float | None,
    ) -> Completion:
        """Queue one neutral request with target cloud on the cloud relay kind, poll it, read the result."""
        user_id = get_job_user()
        if user_id is None:
            raise ProviderError(NO_USER_MESSAGE)
        try:
            present = self._client.relay_presence_checked(user_id, CLOUD_KIND)
        except CoreError as exc:
            raise ProviderUnreachable(UNREACHABLE_MESSAGE, code="relay_offline") from exc
        if not present:
            raise ProviderError(NO_CLOUD_KEY_MESSAGE, code=NO_CLOUD_KEY_CODE)
        request = neutral_request(
            target=CLOUD_TARGET,
            system=system,
            user=user,
            images=images,
            temperature=temperature,
            max_tokens=self._max_tokens,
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
        result = neutral_result(answer)
        return Completion(text=result_text(result), usage=_usage(result))


def build_addon_cloud(
    config: Config,
    client: AddonClient | None,
    audit: AuditSink,
) -> Provider | None:
    """The add-on cloud provider as the router uses it: guarded(inner). None without a client or section.

    The guard runs before the relay call, so a blocked text is never queued for the add-on.
    """
    if client is None or ADDON_SECTION not in config.sections:
        return None
    return guarded(AddonCloudProvider(config, client), audit)
