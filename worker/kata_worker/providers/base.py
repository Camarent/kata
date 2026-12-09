"""Provider protocol: one completion call to a model backend, local or cloud.

Each provider names itself, says whether it sends text off the machine, and turns one system
and one user message into a reply string. Failures surface as ProviderError only.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol, TypeVar, runtime_checkable

import httpx
from kata_core.config import Config
from kata_core.jobs.failure import FailureCode, FailureOutcome

PROVIDER_UNAVAILABLE: FailureCode = "provider_unavailable"

TASK_CLASSES = (
    "tag",
    "explain",
    "summary",
    "batch",
    "generate_course",
    "extract_syllabus",
    "scan_classify",
    "scan_extract",
    "quiz_generate",
    "vision",
    "exam_analyse",
)

LogSink = Callable[[str], None]


@dataclass(frozen=True, slots=True)
class ProviderAttempt:
    """One provider the router passed over or tried, and why. `outcome` is from the fixed FailureOutcome set."""

    provider: str
    outcome: FailureOutcome


class ProviderError(Exception):
    """The provider call failed: transport error, bad status, timeout or unreadable reply.

    `code` is the fixed reason code the core stores on the job; the message may name hosts and
    is never stored. `attempts` is the per-provider outcome list a router builds; it is empty
    for an error raised by a single provider.
    """

    def __init__(
        self,
        message: str,
        *,
        code: FailureCode = PROVIDER_UNAVAILABLE,
        attempts: tuple[ProviderAttempt, ...] = (),
    ) -> None:
        super().__init__(message)
        self.code = code
        self.attempts = attempts


class ProviderUnreachable(ProviderError):
    """The provider could not be reached: connect error, timeout, or relay offline or timed out.

    The router trips the provider's circuit breaker on this error only; a plain ProviderError
    (bad status, unreadable reply, cost cap) leaves the breaker alone.
    """


@runtime_checkable
class AvailableProvider(Protocol):
    """A provider that can say it is not usable right now. False makes the router skip it silently."""

    def is_available(self) -> bool: ...


def reason_code(exc: BaseException) -> FailureCode | None:
    """The reason code to store for a failed job: the code of a ProviderError, None for any other error."""
    return exc.code if isinstance(exc, ProviderError) else None


def failure_detail(exc: BaseException) -> list[dict[str, str]]:
    """The per-provider outcomes to post with a failed job: `{provider, outcome}` per attempt.

    Empty for any error that is not a ProviderError carrying attempts. Only fixed vocabulary
    is returned, never the message text of the error.
    """
    if not isinstance(exc, ProviderError):
        return []
    return [{"provider": attempt.provider, "outcome": attempt.outcome} for attempt in exc.attempts]


@dataclass(frozen=True)
class TokenUsage:
    """Token counts the backend reported for one call; cache counts are 0 when not reported."""

    input_tokens: int = 0
    output_tokens: int = 0
    cache_creation_input_tokens: int = 0
    cache_read_input_tokens: int = 0


@dataclass(frozen=True)
class Completion:
    """The reply text plus the usage the backend reported; usage is None when absent or malformed."""

    text: str
    usage: TokenUsage | None


def usage_count(usage: dict[str, object], key: str) -> int | None:
    """One non-negative int from a backend usage block; None when absent, null, boolean or negative."""
    value = usage.get(key)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


FINISH_LENGTH = "length"


def finish_reason(response: httpx.Response) -> object:
    """The first choice's finish_reason of a chat reply; None when the body does not carry one."""
    try:
        return response.json()["choices"][0].get("finish_reason")
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        return None


def raise_if_cut_off(
    text: str,
    reason: object,
    *,
    provider: str,
    field: str,
    cut_value: str,
    advice: str,
    empty_only: bool = False,
) -> None:
    """Raise ProviderError when a reply stopped at the token limit (`reason` equals `cut_value`).

    A cut-off reply raises even with text, so a partial answer never reaches the caller as whole.
    `empty_only=True` lets a partial reply through and raises for an empty one only.
    `advice` names the config key to raise and goes into the message.
    """
    if reason != cut_value or (empty_only and text.strip()):
        return
    state = "is empty" if not text.strip() else "was cut short"
    raise ProviderError(f"{provider} reply {state} and {field} is {cut_value}: {advice}")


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


@runtime_checkable
class UsageProvider(Protocol):
    """A provider that also returns the reply usage. `complete` is `complete_with_usage(...).text`."""

    def complete_with_usage(
        self, system: str, user: str, temperature: float | None = None
    ) -> Completion: ...


# One image: (media_type, raw bytes). The provider encodes the bytes for its own API.
ImageInput = tuple[str, bytes]


@runtime_checkable
class VisionProvider(Protocol):
    """A provider that takes images with the user message. Text-only providers do not match."""

    # True when the configured model takes images; `vision_flag` reads it from the config.
    vision: bool
    # The configured model name, named in the route message when the model takes no images.
    model_name: str

    def complete_vision(
        self,
        system: str,
        user: str,
        images: Sequence[ImageInput],
        temperature: float | None = None,
    ) -> Completion: ...


def require_vision(provider: Provider) -> VisionProvider:
    """The provider as a VisionProvider; ProviderError when it has no complete_vision."""
    if not isinstance(provider, VisionProvider):
        raise ProviderError(f"provider {provider.name} does not take images")
    return provider


VISION_KEY = "vision"
MODEL_VISION_SECTION = "model_vision"


def vision_flag(config: Config, section: str, model: str) -> bool:
    """Whether `model` takes images: its `[model_vision]` entry first, else the `vision` key of `section`.

    False when neither names it. The `[model_vision]` keys are literal model names.
    """
    overrides = config.sections.get(MODEL_VISION_SECTION, {})
    if model in overrides:
        return bool(overrides[model])
    return bool(config.sections.get(section, {}).get(VISION_KEY, False))
