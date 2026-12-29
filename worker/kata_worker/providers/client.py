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

from pydantic import ValidationError

from kata_core.config import Config
from kata_core.jobs.failure import FailureCode
from kata_core.relay.contract import NeutralImage, NeutralRequest, NeutralResult, Target

from kata_worker.core_client import (
    CLOUD_KIND,
    RELAY_KIND,
    CoreError,
    RelayCallState,
    RequestTooLarge,
)
from kata_worker.providers.base import (
    Completion,
    ImageInput,
    ProviderError,
    ProviderUnreachable,
    TokenUsage,
)
from kata_worker.user_context import get_job_user, get_task_class

CLOUD_TARGET: Target = "cloud"
LOCAL_TARGET: Target = "local"
RELAY_OFFLINE_CODE: Final = "relay_offline"
KIND_OF_TARGET: dict[Target, str] = {LOCAL_TARGET: RELAY_KIND, CLOUD_TARGET: CLOUD_KIND}
RELAY_SECTION = "relay"
TIMEOUT_KEY = "timeout_seconds"
MAX_TOKENS_KEY = "max_tokens"
CONTRACT_VERSION: Final = 2
DONE = "done"
FAILED = "failed"
POLL_INTERVAL_SECONDS = 0.5
NO_USER_MESSAGE = "relay call needs a job user: no user is set for this job"
UNREACHABLE_MESSAGE = "relay add-on unreachable: the core did not take or report the call"
FAILED_MESSAGE = "relay add-on reported a failure for the call"
MODEL_REJECTED_REASON = "model_rejected"
MODEL_REJECTED_MESSAGE = "relay add-on reported that the model rejected the call"
NO_ENGINE_REASON = "no_engine"
NO_ENGINE_MESSAGE = "no engine can answer the call: no local model and no cloud engine is set up"
SECRET_BLOCKED_REASON = "secret_blocked"
SECRET_BLOCKED_MESSAGE = (
    "the call was blocked: its text holds a secret the cloud engine will not receive"
)
NO_ANSWER_MESSAGE = "relay call is done but carries no answer"
UNREADABLE_RESULT_MESSAGE = "relay answer is not a neutral result"
TIMEOUT_MESSAGE = "relay add-on did not answer within the [relay] timeout_seconds"
REASONING_ONLY_MESSAGE = (
    "relay answer has no reply text: the model returned no text; raise [relay] max_tokens"
)
# Failure reasons the core reports for the engine chooser, with their fixed message and error code.
ENGINE_FAILURES: dict[str, tuple[str, FailureCode]] = {
    NO_ENGINE_REASON: (NO_ENGINE_MESSAGE, "no_engine"),
    "local_unreachable": ("the local engine could not be reached", "local_unreachable"),
    "local_timeout": ("the local engine did not answer in time", "local_timeout"),
    "local_busy": ("the local engine is busy", "local_busy"),
    "cloud_error": ("the cloud engine failed the call", "cloud_error"),
    "all_failed": ("every engine failed the call", "all_failed"),
}
NO_KEY_REASON = "no_key"
AUTH_REASON = "auth"
NO_CLOUD_KEY_CODE: FailureCode = "no_cloud_key"
NO_CLOUD_KEY_MESSAGE = "No cloud key: add yours in the add-on under Settings, Cloud models."
AUTH_MESSAGE = "Cloud key rejected: check it in the add-on under Settings, Cloud models."
TOO_LARGE_MESSAGE = "the relay call is too large: the core refused the request"
# Provider reasons of the add-on contract: the job code is the reason itself. Keys are every ProviderReason.
PROVIDER_REASON_FAILURES: dict[str, tuple[str, FailureCode]] = {
    "no_credit": ("the provider reported no credit for the call", "no_credit"),
    "key_rejected": (AUTH_MESSAGE, "key_rejected"),
    "model_not_found": ("the provider reported that the model was not found", "model_not_found"),
    "too_large": (TOO_LARGE_MESSAGE, "too_large"),
    "secret_blocked": (SECRET_BLOCKED_MESSAGE, "secret_blocked"),
    "offline": ("the provider reported that it is offline", "offline"),
    "permission_missing": (
        "the provider reported a missing permission for the call",
        "permission_missing",
    ),
}
# Old add-on reason names, read as the current reason they stand for.
LEGACY_REASON_ALIASES: dict[str, str] = {AUTH_REASON: "key_rejected"}
LOCAL_REFUSED_MESSAGE = "the local engine refused the call: its access settings do not allow it"
LOCAL_MODEL_NOT_FOUND_MESSAGE = (
    "the local engine does not have the model: it was removed or never installed"
)
# The provider reasons that name the cloud, worded for the local target: a local call has no cloud key or account.
LOCAL_REASON_FAILURES: dict[str, tuple[str, FailureCode]] = {
    "key_rejected": (LOCAL_REFUSED_MESSAGE, "model_error"),
    "no_credit": (FAILED_MESSAGE, "model_error"),
    "model_not_found": (LOCAL_MODEL_NOT_FOUND_MESSAGE, "model_error"),
}


class ClientCore(Protocol):
    """The core calls the client provider needs: queue a relay call, poll it, read presence."""

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int: ...

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState: ...

    def relay_presence(self, user_id: int, kind: str) -> bool: ...

    def relay_presence_checked(self, user_id: int, kind: str) -> bool: ...


def neutral_request(
    *,
    target: Target,
    system: str,
    user: str,
    temperature: float | None,
    max_tokens: int,
    images: Sequence[NeutralImage] = (),
) -> str:
    """The queued request: one NeutralRequest as JSON, naming the routed task class and no model."""
    request = NeutralRequest(
        v=CONTRACT_VERSION,
        target=target,
        task_class=get_task_class(),
        system=system,
        user=user,
        images=list(images),
        temperature=temperature,
        max_tokens=max_tokens,
    )
    return request.model_dump_json()


def neutral_result(answer: str) -> NeutralResult:
    """The add-on answer as a NeutralResult; ProviderError when it is not one."""
    try:
        return NeutralResult.model_validate_json(answer)
    except ValidationError as exc:
        raise ProviderError(UNREADABLE_RESULT_MESSAGE, code="model_error") from exc


def result_text(result: NeutralResult) -> str:
    """The reply text of a neutral result; ProviderError when the engine returned no text."""
    if not result.text:
        raise ProviderError(REASONING_ONLY_MESSAGE, code="model_error")
    return result.text


def _answer_or_none(
    state: RelayCallState, failure: Callable[[RelayCallState], ProviderError]
) -> str | None:
    """The answer once the call is done; None while it is still waiting. Raises `failure` on a failed call."""
    if state.state == FAILED:
        raise failure(state)
    if state.state != DONE:
        return None
    if state.answer is None:
        raise ProviderError(NO_ANSWER_MESSAGE, code="model_error")
    return state.answer


def await_relay_answer(
    enqueue: Callable[[], int],
    client: ClientCore,
    user_id: int,
    *,
    timeout: float,
    failure: Callable[[RelayCallState], ProviderError],
    clock: Callable[[], float],
    sleep: Callable[[float], None],
) -> str:
    """Queue one relay call through `enqueue`, poll until it is answered; return the answer text.

    Raises `failure(state)` when the call failed, ProviderError when it is done without an answer,
    ProviderUnreachable on timeout or when the core refuses the call (CoreError).
    """
    try:
        job_id = enqueue()
        deadline = clock() + timeout
        while True:
            answer = _answer_or_none(client.poll_relay_call(job_id, user_id), failure)
            if answer is not None:
                return answer
            if clock() >= deadline:
                raise ProviderUnreachable(TIMEOUT_MESSAGE, code="relay_timeout")
            sleep(POLL_INTERVAL_SECONDS)
    except RequestTooLarge as exc:
        raise ProviderError(TOO_LARGE_MESSAGE, code="too_large") from exc
    except CoreError as exc:
        raise ProviderUnreachable(UNREACHABLE_MESSAGE, code="relay_offline") from exc


def _token_usage(result: NeutralResult) -> TokenUsage | None:
    """The usage the engine reported for the result; None when the answer carries none."""
    if result.usage is None:
        return None
    return TokenUsage(
        input_tokens=result.usage.input_tokens,
        output_tokens=result.usage.output_tokens,
        model=result.usage.model,
    )


def _unrecognised_code(target: Target) -> FailureCode:
    """The job code of a failure with no known reason: the cloud engine's, or the local model's."""
    return "cloud_error" if target == CLOUD_TARGET else "model_error"


def _failure(target: Target, state: RelayCallState) -> ProviderError:
    """The error for a failed call: an engine failure, then the reason the target's engine gives."""
    reason = state.reason or ""
    entry = ENGINE_FAILURES.get(reason)
    if entry is not None:
        message, code = entry
        return ProviderError(message, code=code)
    if reason == SECRET_BLOCKED_REASON:
        return ProviderError(
            SECRET_BLOCKED_MESSAGE,
            code="secret_blocked",
            rule=state.rule,
            found_in=state.found_in,
        )
    if target == CLOUD_TARGET and reason == NO_KEY_REASON:
        return ProviderError(NO_CLOUD_KEY_MESSAGE, code=NO_CLOUD_KEY_CODE)
    reason = LEGACY_REASON_ALIASES.get(reason, reason)
    provider = LOCAL_REASON_FAILURES.get(reason) if target == LOCAL_TARGET else None
    if provider is None:
        provider = PROVIDER_REASON_FAILURES.get(reason)
    if provider is not None:
        message, code = provider
        return ProviderError(message, code=code)
    if reason == MODEL_REJECTED_REASON:
        return ProviderError(MODEL_REJECTED_MESSAGE, code=_unrecognised_code(target))
    return ProviderError(FAILED_MESSAGE, code=_unrecognised_code(target))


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

    def complete_counted(
        self, system: str, user: str, temperature: float | None = None
    ) -> Completion:
        """Return the reply text with the usage the engine reported; raise ProviderError on failure."""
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
        return Completion(text=result_text(result), usage=_token_usage(result))
