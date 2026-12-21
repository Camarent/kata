"""Model call for the worker handlers: decode the reply, parse it, and retry with a different request.

The first attempt sends the system prompt as given. Each later attempt adds a retry hint to the system
prompt and, when a shrink function is given, sends the shrunk payload. The attempt count comes from
[worker] model_attempts. Two entry points share one retry loop: ask_json for a JSON reply, and
ask_lines for a reply in tagged lines (the parser gets the reply text).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

from kata_core.jobs.failure import FailureOutcome
from kata_worker.config import worker_config
from kata_worker.json_repair import parse_model_json
from kata_worker.providers.base import ProviderAttempt, ProviderError, ReplyParseError
from kata_worker.providers.client import LOCAL_TARGET
from kata_worker.providers.router import Routed

RETRY_HINT = "Your last reply was not valid JSON: end every array and object and reply with one JSON object only."
LINE_RETRY_HINT = (
    "Your last reply did not follow the line format: write only the lines asked for, one per item."
)
EMPTY_REPLY_MESSAGE = "model reply is empty"
WRONG_SHAPE_MESSAGE = "reply has the wrong shape"
# providers.base PARSE_ERROR is a FailureCode; a ProviderAttempt outcome needs the FailureOutcome type.
PARSE_ERROR_OUTCOME: FailureOutcome = "parse_error"


class ModelRouter(Protocol):
    """The part of the router that ask_json and ask_lines use: one call per task class."""

    def route(
        self, task_class: str, system: str, user: str, *, skip_local: bool = False
    ) -> Routed: ...


@dataclass(frozen=True, slots=True)
class AskResult:
    """The parsed value, the engine that answered it, whether any attempt's reply needed closers, and the attempts used."""

    value: Any
    engine: str
    repaired: bool
    attempts: int


def ask_json(
    router: ModelRouter,
    task_class: str,
    system: str,
    payload: str,
    parse: Callable[[Any], Any],
    *,
    shrink: Callable[[str], str] | None = None,
) -> AskResult:
    """Ask the model for JSON and return the parsed value.

    `parse` gets the decoded JSON of the reply (after the fence strip and the closer repair) and
    raises ValueError or TypeError when the shape is wrong. A blank reply is an error too. Each
    later attempt adds RETRY_HINT to `system` and runs `shrink` on the payload (shrink returns the
    payload unchanged when there is nothing to cut). After the last failed attempt, raise
    ReplyParseError with the last message: the reply error text for an unreadable reply, else
    WRONG_SHAPE_MESSAGE (a parser message can hold reply text, so it is not passed on). A
    ProviderError from the router is re-raised, with the outcomes of the failed local replies
    placed ahead of its own attempts.
    The result's `repaired` is True when any attempt's reply needed closers, failed attempts included.
    """
    return _ask(router, task_class, system, payload, _decode, parse, RETRY_HINT, shrink)


def ask_lines(
    router: ModelRouter,
    task_class: str,
    system: str,
    payload: str,
    parse: Callable[[str], Any],
    *,
    shrink: Callable[[str], str] | None = None,
) -> AskResult:
    """Ask the model for a reply in tagged lines and return what `parse` makes of the reply text.

    `parse` gets the reply text and raises ValueError or TypeError when the reply holds no usable
    line. A blank reply fails. The retry rules are those of ask_json, with LINE_RETRY_HINT in place
    of RETRY_HINT. The result's `repaired` is always False: no closers are repaired in line replies.
    """
    return _ask(router, task_class, system, payload, _read_lines, parse, LINE_RETRY_HINT, shrink)


def _ask(
    router: ModelRouter,
    task_class: str,
    system: str,
    payload: str,
    read: Callable[[str], tuple[Any, bool]],
    parse: Callable[[Any], Any],
    retry_hint: str,
    shrink: Callable[[str], str] | None,
) -> AskResult:
    """The retry loop both entry points share. `read` turns a reply into (data, repaired) or raises
    ValueError; `parse` turns the data into the value or raises ValueError or TypeError."""
    attempts_allowed = int(worker_config().get("worker", "model_attempts"))
    if attempts_allowed < 1:
        raise ValueError("[worker] model_attempts must be at least 1")
    last_message = ""
    any_repaired = False
    current_payload = payload
    # Outcome of each local reply that failed to parse. Once one exists, every later attempt goes to
    # the cloud (a bad local reply is moved once), and a later route error carries them ahead of its own.
    local_failures: list[ProviderAttempt] = []
    for attempt in range(1, attempts_allowed + 1):
        if attempt == 1:
            attempt_system = system
        else:
            attempt_system = "\n\n".join(part for part in (system, retry_hint) if part)
            if shrink is not None:
                current_payload = shrink(current_payload)
        try:
            routed = router.route(
                task_class, attempt_system, current_payload, skip_local=bool(local_failures)
            )
        except ProviderError as exc:
            exc.attempts = (*local_failures, *exc.attempts)
            raise
        try:
            data, repaired = read(routed.reply)
        except ValueError as err:
            last_message = _reject_reply(routed, local_failures, str(err))
            continue
        any_repaired = any_repaired or repaired
        try:
            value = parse(data)
        except (ValueError, TypeError):
            last_message = _reject_reply(routed, local_failures, WRONG_SHAPE_MESSAGE)
            continue
        return AskResult(value=value, engine=routed.engine, repaired=any_repaired, attempts=attempt)
    raise ReplyParseError(last_message)


def _reject_reply(routed: Routed, local_failures: list[ProviderAttempt], message: str) -> str:
    """Record a reply that could not be used: a local one joins local_failures. Returns the message."""
    if routed.engine == LOCAL_TARGET:
        local_failures.append(ProviderAttempt(LOCAL_TARGET, PARSE_ERROR_OUTCOME))
    return message


def _decode(reply: str) -> tuple[Any, bool]:
    """The decoded JSON of a reply and whether closers were appended; a blank reply raises ValueError."""
    if not reply.strip():
        raise ValueError(EMPTY_REPLY_MESSAGE)
    return parse_model_json(reply)


def _read_lines(reply: str) -> tuple[str, bool]:
    """The reply text itself, never repaired; a blank reply raises ValueError."""
    if not reply.strip():
        raise ValueError(EMPTY_REPLY_MESSAGE)
    return reply, False
