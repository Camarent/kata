"""Relay provider: one completion answered by the add-on through the core relay routes.

The call is queued for the job's owner (`get_job_user()`), then polled until the add-on answers,
reports a failure, or `[relay] timeout_seconds` passes. Every failure surfaces as ProviderError
with a fixed message: no host, no URL and no reply text.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Protocol

from kata_core.config import Config

from kata_worker.core_client import CoreError, RelayCallState
from kata_worker.providers.base import ProviderError, ProviderUnreachable
from kata_worker.user_context import get_job_user

RELAY_SECTION = "relay"
TIMEOUT_KEY = "timeout_seconds"
MAX_TOKENS_KEY = "max_tokens"
DONE = "done"
FAILED = "failed"
POLL_INTERVAL_SECONDS = 0.5
NO_USER_MESSAGE = "relay call needs a job user: no user is set for this job"
UNREACHABLE_MESSAGE = "relay add-on unreachable: the core did not take or report the call"
FAILED_MESSAGE = "relay add-on reported a failure for the call"
MODEL_REJECTED_REASON = "model_rejected"
MODEL_REJECTED_MESSAGE = "relay add-on reported that the model rejected the call"
NO_ANSWER_MESSAGE = "relay call is done but carries no answer"
TIMEOUT_MESSAGE = "relay add-on did not answer within the [relay] timeout_seconds"
REASONING_ONLY_MESSAGE = (
    "relay answer has no reply text: the model returned only reasoning; raise [relay] max_tokens"
)


def _message_text(answer: str) -> str:
    """The reply text of a chat-completions answer body; any other answer text comes back unchanged.

    The add-on posts the model server's raw answer body, so a real model's reply sits in
    choices[0].message.content. Empty content next to a reasoning field raises ProviderError:
    the reply was cut off in the reasoning, with no text to return.
    """
    try:
        message = json.loads(answer)["choices"][0]["message"]
        content = message["content"]
    except (ValueError, KeyError, IndexError, TypeError):
        return answer
    if content in (None, "") and "reasoning" in message:
        raise ProviderError(REASONING_ONLY_MESSAGE, code="model_error")
    return content if isinstance(content, str) else answer


class RelayClient(Protocol):
    """The two core calls the relay needs: queue a call, read its state."""

    def enqueue_relay_call(self, user_id: int, request: str) -> int: ...

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState: ...

    def relay_presence(self, user_id: int) -> bool: ...


class RelayPoller(Protocol):
    """The one core call the shared poll loop needs: read the state of a queued call."""

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState: ...


def _relay_failure(state: RelayCallState) -> ProviderError:
    """The error for a failed relay call: a model rejection gets its own fixed message, others the generic one."""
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
        """Return the add-on answer for one system and one user message; raise ProviderError on failure.

        The queued request is a JSON chat-completions body without a model: the add-on fills the model in.
        `temperature` is sent only when not None.
        """
        user_id = get_job_user()
        if user_id is None:
            raise ProviderError(NO_USER_MESSAGE)
        body: dict[str, object] = {
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "max_tokens": self._max_tokens,
        }
        if temperature is not None:
            body["temperature"] = temperature
        request = json.dumps(body)
        answer = await_relay_answer(
            lambda: self._client.enqueue_relay_call(user_id, request),
            self._client,
            user_id,
            timeout=self._timeout,
            failure=_relay_failure,
            clock=self._clock,
            sleep=self._sleep,
        )
        return _message_text(answer)
