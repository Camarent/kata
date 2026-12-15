"""Router: send one task class to its target, local or cloud, through one client provider.

`Router.route` and `route_vision` look up the target of the task class and call that provider
once. The client engine does the fall-through between engines, so the router has no chain, no
breaker, no policy and no cost cap. A `ProviderError`, including one raised by `validate`, becomes
`RouteExhausted` carrying the provider's code and one attempt. `build_router` reads the [targets]
section and builds the two client providers over the relay.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass

from kata_core.config import (
    TARGET_VALUES,
    TARGETS_SECTION,
    TEMPERATURE_SECTION,
    TEMPERATURE_UNSET,
    Config,
)
from kata_core.jobs.failure import FailureCode, FailureOutcome

from kata_worker.core_client import CoreClient
from kata_worker.providers.base import (
    PROVIDER_UNAVAILABLE,
    TASK_CLASSES,
    ImageInput,
    ProviderAttempt,
    ProviderError,
    ProviderUnreachable,
    Provider,
    VisionProvider,
    require_vision,
    with_temperature,
)
from kata_worker.providers.client import CLOUD_TARGET, LOCAL_TARGET, ClientProvider
from kata_worker.user_context import current_task_class

logger = logging.getLogger(__name__)

NO_VISION: FailureOutcome = "no_vision"
NOT_CONFIGURED: FailureOutcome = "not_configured"


class RoutingError(Exception):
    """The [routing] config or a Router chain is bad: unknown class or provider, or an empty chain."""


class RouteExhausted(ProviderError):
    """The target of the task class was not configured, refused the call, or failed.

    Names the target and the reason only. `no_vision` is true when the target is text-only.
    `skipped_models` names the target of the text-only provider (the worker sends no model name),
    so the caller can say which target to change. `attempts` holds the one outcome of the target.
    """

    def __init__(
        self,
        message: str,
        *,
        no_vision: bool = False,
        skipped_models: tuple[str, ...] = (),
        code: FailureCode = PROVIDER_UNAVAILABLE,
        attempts: tuple[ProviderAttempt, ...] = (),
    ) -> None:
        super().__init__(message, code=code, attempts=attempts)
        self.no_vision = no_vision
        self.skipped_models = skipped_models


@dataclass(frozen=True)
class Routed:
    """A reply and the engine that answered it: "local" or "cloud"."""

    reply: str
    engine: str


def _failure_outcome(exc: ProviderError) -> FailureOutcome:
    """The stored outcome of a provider call that raised: from the error's class and code only."""
    if isinstance(exc, ProviderUnreachable):
        return "timeout" if exc.code == "relay_timeout" else "unreachable"
    if exc.code == "no_cloud_key":
        return "no_cloud_key"
    if exc.code == "secret_blocked":
        return "secret_blocked"
    return "model_error"


class Router:
    """Routes one task class to its target provider. Built with `build_router` or directly."""

    def __init__(
        self,
        targets: Mapping[str, str],
        providers: Mapping[str, Provider],
        log: Callable[[str], None],
        temperatures: Mapping[str, float] | None = None,
    ) -> None:
        self._targets = dict(targets)
        self._providers = dict(providers)
        self._log = log
        # Task class -> temperature; a class absent here sends no temperature field.
        self._temperatures = dict(temperatures or {})

    def target_of(self, task_class: str) -> str:
        """The target ("local" or "cloud") of the task class; RoutingError for an unknown class."""
        if task_class not in self._targets:
            raise RoutingError(f"unknown task class: {task_class}")
        return self._targets[task_class]

    def route(
        self,
        task_class: str,
        system: str,
        user: str,
        validate: Callable[[str], None] | None = None,
    ) -> Routed:
        temperature = self._temperatures.get(task_class)
        return self._call(
            task_class,
            lambda provider: with_temperature(provider.complete, temperature, system, user),
            validate=validate,
        )

    def route_vision(
        self, task_class: str, system: str, user: str, images: Sequence[ImageInput]
    ) -> Routed:
        """Like `route`, but the target must take images; a text-only target is refused."""
        temperature = self._temperatures.get(task_class)
        return self._call(
            task_class,
            lambda provider: (
                with_temperature(
                    require_vision(provider).complete_vision, temperature, system, user, images
                ).text
            ),
            needs_vision=True,
        )

    def _call(
        self,
        task_class: str,
        call: Callable[[Provider], str],
        *,
        validate: Callable[[str], None] | None = None,
        needs_vision: bool = False,
    ) -> Routed:
        """Call the target provider once; a ProviderError becomes RouteExhausted."""
        target = self.target_of(task_class)
        provider = self._providers.get(target)
        if provider is None:
            self._log(f"route {task_class}: {target}={NOT_CONFIGURED}")
            raise RouteExhausted(
                f"route exhausted for {task_class}: {target}={NOT_CONFIGURED}",
                attempts=(ProviderAttempt(target, NOT_CONFIGURED),),
            )
        if needs_vision and not (isinstance(provider, VisionProvider) and provider.vision):
            self._log(f"route {task_class}: {target}={NO_VISION}")
            raise RouteExhausted(
                f"route exhausted for {task_class}: {target}={NO_VISION}",
                no_vision=True,
                skipped_models=(target,),
                attempts=(ProviderAttempt(target, NO_VISION),),
            )
        with current_task_class(task_class):
            try:
                reply = call(provider)
                if validate is not None:
                    validate(reply)
            except ProviderError as exc:
                kind = type(exc).__name__
                self._log(f"route {task_class}: {target} failed: {kind} ({exc.code})")
                raise RouteExhausted(
                    f"route exhausted for {task_class}: {target}={kind}",
                    code=exc.code,
                    attempts=(
                        ProviderAttempt(
                            target,
                            _failure_outcome(exc),
                            rule=exc.rule,
                            found_in=exc.found_in,
                        ),
                    ),
                ) from exc
        self._log(f"route {task_class}: answered by {target}")
        return Routed(reply=reply, engine=target)


def _read_targets(cfg: Config) -> dict[str, str]:
    """Task class -> target for every class in TASK_CLASSES; a missing or unknown value raises."""
    table = cfg.sections.get(TARGETS_SECTION)
    if table is None:
        raise RoutingError(f"no [{TARGETS_SECTION}] section in config")
    missing = [task_class for task_class in TASK_CLASSES if task_class not in table]
    if missing:
        raise RoutingError(f"no target in [{TARGETS_SECTION}] for task class: {', '.join(missing)}")
    targets: dict[str, str] = {}
    for task_class in TASK_CLASSES:
        target = str(cfg.get(TARGETS_SECTION, task_class))
        if target not in TARGET_VALUES:
            raise RoutingError(f"unknown target {target} for task class {task_class}")
        targets[task_class] = target
    return targets


def _temperatures(cfg: Config) -> dict[str, float]:
    """Task class -> temperature for each class that sets one in [temperature]; unset classes are absent."""
    table = cfg.sections.get(TEMPERATURE_SECTION, {})
    return {
        task_class: float(value)
        for task_class, value in table.items()
        if value != TEMPERATURE_UNSET
    }


def build_router(cfg: Config, relay: CoreClient) -> Router:
    """Build the Router from [targets] and the two client providers, local and cloud, over `relay`."""
    providers: dict[str, Provider] = {
        LOCAL_TARGET: ClientProvider(cfg, relay, LOCAL_TARGET),
        CLOUD_TARGET: ClientProvider(cfg, relay, CLOUD_TARGET),
    }
    return Router(_read_targets(cfg), providers, logger.info, _temperatures(cfg))
