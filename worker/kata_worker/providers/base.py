"""Provider protocol: one completion call to a model backend, local or cloud.

Each provider names itself, says whether it sends text off the machine, and turns one system
and one user message into a reply string. Failures surface as ProviderError only.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol, TypeVar, runtime_checkable

from kata_core.jobs.failure import FailureCode, FailureOutcome, FoundIn, SecretRule

PROVIDER_UNAVAILABLE: FailureCode = "provider_unavailable"
PARSE_ERROR: FailureCode = "parse_error"
PARSE_MESSAGE_LIMIT = 120

TASK_CLASSES = (
    "tag",
    "explain",
    "summary",
    "batch",
    "generate_course",
    "scan_classify",
    "scan_extract",
    "scan_match",
    "quiz_generate",
    "vision",
    "exam_analyse",
    "study_quick",
    "tutor",
)


@dataclass(frozen=True, slots=True)
class ProviderAttempt:
    """One provider the router passed over or tried, and why. `outcome` is from the fixed FailureOutcome set.

    `rule` and `found_in` are set only for a `secret_blocked` outcome: the secret kind and where it was found.
    `message` is set only for a `parse_error` outcome: a short parser message, never reply text.
    """

    provider: str
    outcome: FailureOutcome
    rule: SecretRule | None = None
    found_in: FoundIn | None = None
    message: str | None = None


class ProviderError(Exception):
    """The provider call failed: transport error, bad status, timeout or unreadable reply.

    `code` is the fixed reason code the core stores on the job; the message may name hosts and
    is never stored. `attempts` is the per-provider outcome list a router builds; it is empty
    for an error raised by a single provider. `rule` and `found_in` are set only for a
    `secret_blocked` error, and are copied into the attempt the router builds.
    """

    def __init__(
        self,
        message: str,
        *,
        code: FailureCode = PROVIDER_UNAVAILABLE,
        attempts: tuple[ProviderAttempt, ...] = (),
        rule: SecretRule | None = None,
        found_in: FoundIn | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.attempts = attempts
        self.rule = rule
        self.found_in = found_in


class ReplyParseError(ProviderError):
    """The model reply could not be parsed: code `parse_error`, one worker attempt carrying the message.

    The message is cut to PARSE_MESSAGE_LIMIT characters; pass the parser's message, never reply text.
    """

    def __init__(self, message: str) -> None:
        cut = message[:PARSE_MESSAGE_LIMIT]
        super().__init__(
            cut,
            code=PARSE_ERROR,
            attempts=(ProviderAttempt(provider="worker", outcome="parse_error", message=cut),),
        )


class ProviderUnreachable(ProviderError):
    """The provider could not be reached: connect error, timeout, or relay offline or timed out.

    The router trips the provider's circuit breaker on this error only; a plain ProviderError
    (bad status, unreadable reply, cost cap) leaves the breaker alone.
    """


def reason_code(exc: BaseException) -> FailureCode | None:
    """The reason code to store for a failed job: the code of a ProviderError, None for any other error."""
    return exc.code if isinstance(exc, ProviderError) else None


def failure_detail(exc: BaseException) -> list[dict[str, str]]:
    """The per-provider outcomes to post with a failed job: `{provider, outcome}` per attempt.

    Empty for any error that is not a ProviderError carrying attempts. Only fixed vocabulary
    is returned, never the message text of the error. `rule` and `found_in` are added to an
    attempt only when it has them (a secret_blocked outcome).
    """
    if not isinstance(exc, ProviderError):
        return []
    return [_attempt_detail(attempt) for attempt in exc.attempts]


def _attempt_detail(attempt: ProviderAttempt) -> dict[str, str]:
    """One attempt as the detail entry the core stores; rule and found_in only when set."""
    entry = {"provider": attempt.provider, "outcome": attempt.outcome}
    if attempt.rule is not None:
        entry["rule"] = attempt.rule
    if attempt.found_in is not None:
        entry["found_in"] = attempt.found_in
    if attempt.message is not None:
        entry["message"] = attempt.message
    return entry


@dataclass(frozen=True)
class TokenUsage:
    """Token counts the backend reported for one call; cache counts are 0 when not reported.

    `model` is the model name the backend reports; "" when none is given.
    """

    input_tokens: int = 0
    output_tokens: int = 0
    cache_creation_input_tokens: int = 0
    cache_read_input_tokens: int = 0
    model: str = ""


@dataclass(frozen=True)
class Completion:
    """The reply text plus the usage the backend reported; usage is None when absent or malformed."""

    text: str
    usage: TokenUsage | None


@runtime_checkable
class Provider(Protocol):
    """A model backend. `is_cloud` is True when text leaves the machine.

    `temperature` is the sampling temperature of the task class (0..2), or None to send no field.
    """

    name: str
    is_cloud: bool

    def complete(self, system: str, user: str, temperature: float | None = None) -> str: ...


_Reply = TypeVar("_Reply")


def with_temperature(
    call: Callable[..., _Reply], temperature: float | None, *args: object
) -> _Reply:
    """Call `call(*args)`, adding `temperature=` only when it is set.

    A provider written before the temperature argument, or a fake without it, is called without the
    keyword when the task class has no temperature, so it keeps working unchanged.
    """
    if temperature is None:
        return call(*args)
    return call(*args, temperature=temperature)


# One image: (media_type, raw bytes). The provider encodes the bytes for its own API.
ImageInput = tuple[str, bytes]


@runtime_checkable
class VisionProvider(Protocol):
    """A provider that takes images with the user message. Text-only providers do not match."""

    # True when the configured model takes images.
    vision: bool

    def complete_vision(
        self,
        system: str,
        user: str,
        images: Sequence[ImageInput],
        temperature: float | None = None,
    ) -> Completion: ...


@runtime_checkable
class CountedProvider(Protocol):
    """A provider that returns the reply with the usage the backend reported. Plain providers do not match."""

    def complete_counted(
        self, system: str, user: str, temperature: float | None = None
    ) -> Completion: ...


def require_vision(provider: Provider) -> VisionProvider:
    """The provider as a VisionProvider; ProviderError when it has no complete_vision."""
    if not isinstance(provider, VisionProvider):
        raise ProviderError(f"provider {provider.name} does not take images")
    return provider
