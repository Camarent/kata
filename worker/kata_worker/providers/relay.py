"""Relay provider: one completion answered by the add-on through the core relay routes.

The call is queued for the job's owner (`get_job_user()`) as a neutral request (contract v2, target
local), then polled until the add-on answers, reports a failure, or `[relay] timeout_seconds` passes.
The answer is a neutral result; its text is the reply. Every failure surfaces as ProviderError
with a fixed message: no host, no URL and no reply text.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Sequence
from typing import Final, Protocol

from pydantic import ValidationError

from kata_core.config import Config
from kata_core.jobs.failure import FailureCode
from kata_core.relay.contract import NeutralImage, NeutralRequest, NeutralResult, Target

from kata_worker.core_client import CoreError, RelayCallState
from kata_worker.providers.base import ProviderError, ProviderUnreachable
from kata_worker.user_context import get_job_user, get_task_class

RELAY_SECTION = "relay"
TIMEOUT_KEY = "timeout_seconds"
MAX_TOKENS_KEY = "max_tokens"
LOCAL_TARGET: Target = "local"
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
    SECRET_BLOCKED_REASON: (SECRET_BLOCKED_MESSAGE, "secret_blocked"),
}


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


class RelayClient(Protocol):
    """The two core calls the relay needs: queue a call, read its state."""

    def enqueue_relay_call(self, user_id: int, request: str) -> int: ...

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState: ...

    def relay_presence(self, user_id: int) -> bool: ...


class RelayPoller(Protocol):
    """The one core call the shared poll loop needs: read the state of a queued call."""

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState: ...


def _engine_failure(state: RelayCallState) -> ProviderError | None:
    """The error for a call the core failed for the engine chooser; None for any other reason."""
    entry = ENGINE_FAILURES.get(state.reason or "")
    if entry is None:
        return None
    message, code = entry
    return ProviderError(message, code=code)


def _relay_failure(state: RelayCallState) -> ProviderError:
    """The error for a failed relay call: an engine failure or a model rejection gets its own fixed message."""
    engine = _engine_failure(state)
    if engine is not None:
        return engine
    if state.reason == MODEL_REJECTED_REASON:
        return ProviderError(MODEL_REJECTED_MESSAGE, code="model_error")
    return ProviderError(FAILED_MESSAGE, code="model_error")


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
    client: RelayPoller,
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
    except CoreError as exc:
        raise ProviderUnreachable(UNREACHABLE_MESSAGE, code="relay_offline") from exc


class RelayProvider:
    """Completion through the add-on relay; never cloud, and it takes no images."""

    name = "relay"
    is_cloud = False
    vision = False

    def __init__(
        self,
        config: Config,
        client: RelayClient,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._timeout = float(config.get(RELAY_SECTION, TIMEOUT_KEY))
        self._max_tokens = int(config.get(RELAY_SECTION, MAX_TOKENS_KEY))
        self._client = client
        self._clock = clock
        self._sleep = sleep

    def is_available(self) -> bool:
        """False when no job user is set or the add-on of that user has not polled recently."""
        user_id = get_job_user()
        if user_id is None:
            return False
        return self._client.relay_presence(user_id)

    def complete(self, system: str, user: str, temperature: float | None = None) -> str:
        """Return the reply text for one system and one user message; raise ProviderError on failure.

        The queued request is a neutral request with target local and no model: the engine picks it.
        `temperature` is sent only when not None.
        """
        user_id = get_job_user()
        if user_id is None:
            raise ProviderError(NO_USER_MESSAGE)
        request = neutral_request(
            target=LOCAL_TARGET,
            system=system,
            user=user,
            temperature=temperature,
            max_tokens=self._max_tokens,
        )
        answer = await_relay_answer(
            lambda: self._client.enqueue_relay_call(user_id, request),
            self._client,
            user_id,
            timeout=self._timeout,
            failure=_relay_failure,
            clock=self._clock,
            sleep=self._sleep,
        )
        return result_text(neutral_result(answer))
