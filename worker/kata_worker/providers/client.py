"""Client provider: one completion answered through the add-on, on the local or the cloud target.

One class for both targets. The call is queued for the job's owner (`get_job_user()`) as a neutral
request (contract v2) with the target named, on the relay kind of that target, then polled until
the add-on answers, reports a failure, or `[relay] timeout_seconds` passes. The answer is a neutral
result; its text is the reply. The worker sends no model name, provider name or URL. Every failure
surfaces as ProviderError or ProviderUnreachable with a fixed message: no host, no URL, no reply text.
"""

from __future__ import annotations

import base64
import time
from collections.abc import Callable, Sequence
from typing import Final, Protocol

from kata_core.config import Config
from kata_core.relay.contract import NeutralImage, NeutralResult, Target

from kata_worker.core_client import RELAY_KIND, CoreError, RelayCallState
from kata_worker.providers.addon_cloud import (
    AUTH_MESSAGE,
    AUTH_REASON,
    CLOUD_KIND,
    NO_CLOUD_KEY_CODE,
    NO_CLOUD_KEY_MESSAGE,
    NO_KEY_REASON,
)
from kata_worker.providers.base import Completion, ImageInput, ProviderError, ProviderUnreachable
from kata_worker.providers.relay import (
    ENGINE_FAILURES,
    FAILED_MESSAGE,
    MAX_TOKENS_KEY,
    MODEL_REJECTED_MESSAGE,
    MODEL_REJECTED_REASON,
    NO_USER_MESSAGE,
    RELAY_SECTION,
    TIMEOUT_KEY,
    UNREACHABLE_MESSAGE,
    await_relay_answer,
    neutral_request,
    neutral_result,
    result_text,
)
from kata_worker.user_context import get_job_user

CLOUD_TARGET: Target = "cloud"
LOCAL_TARGET: Target = "local"
RELAY_OFFLINE_CODE: Final = "relay_offline"
KIND_OF_TARGET: dict[Target, str] = {LOCAL_TARGET: RELAY_KIND, CLOUD_TARGET: CLOUD_KIND}


class ClientCore(Protocol):
    """The core calls the client provider needs: queue a relay call, poll it, read presence."""

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int: ...

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState: ...

    def relay_presence(self, user_id: int, kind: str) -> bool: ...

    def relay_presence_checked(self, user_id: int, kind: str) -> bool: ...


def _failure(target: Target, state: RelayCallState) -> ProviderError:
    """The error for a failed call: an engine failure, then the reason the target's engine gives."""
    entry = ENGINE_FAILURES.get(state.reason or "")
    if entry is not None:
        message, code = entry
        return ProviderError(message, code=code)
    if target == CLOUD_TARGET and state.reason == NO_KEY_REASON:
        return ProviderError(NO_CLOUD_KEY_MESSAGE, code=NO_CLOUD_KEY_CODE)
    if target == CLOUD_TARGET and state.reason == AUTH_REASON:
        return ProviderError(AUTH_MESSAGE, code="model_error")
    if state.reason == MODEL_REJECTED_REASON:
        return ProviderError(MODEL_REJECTED_MESSAGE, code="model_error")
    return ProviderError(FAILED_MESSAGE, code="model_error")


class ClientProvider:
    """Completion through the add-on on one target: local (relay) or cloud (add-on cloud engine)."""

    def __init__(
        self,
        config: Config,
        client: ClientCore,
        target: Target,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.name: str = target
        self.is_cloud: bool = target == CLOUD_TARGET
        self.vision: bool = self.is_cloud
        self._target = target
        self._kind = KIND_OF_TARGET[target]
        self._timeout = float(config.get(RELAY_SECTION, TIMEOUT_KEY))
        self._max_tokens = int(config.get(RELAY_SECTION, MAX_TOKENS_KEY))
        self._client = client
        self._clock = clock
        self._sleep = sleep

    def complete(self, system: str, user: str, temperature: float | None = None) -> str:
        """Return the reply text for one system and one user message; raise ProviderError on failure."""
        return self._send(system, user, (), temperature).text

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

    def _check_presence(self, user_id: int) -> None:
        """Raise before any call is queued when no client of this target polled recently."""
        try:
            if self.is_cloud:
                present = self._client.relay_presence_checked(user_id, self._kind)
            else:
                present = self._client.relay_presence(user_id, self._kind)
        except CoreError as exc:
            raise ProviderUnreachable(UNREACHABLE_MESSAGE, code=RELAY_OFFLINE_CODE) from exc
        if present:
            return
        if self.is_cloud:
            raise ProviderError(NO_CLOUD_KEY_MESSAGE, code=NO_CLOUD_KEY_CODE)
        raise ProviderUnreachable(UNREACHABLE_MESSAGE, code=RELAY_OFFLINE_CODE)

    def _send(
        self,
        system: str,
        user: str,
        images: Sequence[NeutralImage],
        temperature: float | None,
    ) -> Completion:
        """Queue one neutral request for this target, poll it, read the reply text."""
        user_id = get_job_user()
        if user_id is None:
            raise ProviderError(NO_USER_MESSAGE)
        self._check_presence(user_id)
        request = neutral_request(
            target=self._target,
            system=system,
            user=user,
            images=images,
            temperature=temperature,
            max_tokens=self._max_tokens,
        )
        answer = await_relay_answer(
            lambda: self._client.enqueue_relay_call(user_id, request, self._kind),
            self._client,
            user_id,
            timeout=self._timeout,
            failure=lambda state: _failure(self._target, state),
            clock=self._clock,
            sleep=self._sleep,
        )
        result: NeutralResult = neutral_result(answer)
        return Completion(text=result_text(result), usage=None)
