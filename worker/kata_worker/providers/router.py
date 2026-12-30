"""Router: send one task class to its target, local or cloud, through one client provider.

`Router.route` and `route_vision` look up the target of the task class and call that provider
once. The client engine does the fall-through between engines, so the router has no chain, no
breaker, no policy and no cost cap. A `ProviderError` becomes `RouteExhausted` carrying the provider's code and one attempt. `build_router`
takes each task class's target from the engine of the first tier in its model chain, and builds the
two client providers over the relay.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import TypeGuard, get_args

from kata_core.config import (
    TEMPERATURE_SECTION,
    TEMPERATURE_UNSET,
    Config,
)
from kata_core.jobs.failure import FailureCode, FailureOutcome, ProviderReason
from kata_core.model_routing import RoutingError, load_routing, require_classes, resolve_chain

from kata_worker.core_client import CoreClient
from kata_worker.providers.base import (
    PROVIDER_UNAVAILABLE,
    TASK_CLASSES,
    Completion,
    CountedProvider,
    ImageInput,
    ProviderAttempt,
    ProviderError,
    ProviderUnreachable,
    Provider,
    TokenUsage,
    VisionProvider,
    require_vision,
    with_temperature,
)
from kata_worker.providers.client import CLOUD_TARGET, LOCAL_TARGET, ClientProvider
from kata_worker.user_context import current_task_class

logger = logging.getLogger(__name__)

NO_VISION: FailureOutcome = "no_vision"
NOT_CONFIGURED: FailureOutcome = "not_configured"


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
    """A reply and the engine that answered it: "local" or "cloud".

    `usage` is the usage the engine reported; None when the provider reports none.
    """

    reply: str
    engine: str
    usage: TokenUsage | None = None


_PROVIDER_REASONS: frozenset[str] = frozenset(get_args(ProviderReason))


def _is_provider_reason(code: FailureCode) -> TypeGuard[ProviderReason]:
    """True when the code is one of the add-on's provider reasons."""
    return code in _PROVIDER_REASONS


def _failure_outcome(exc: ProviderError) -> FailureOutcome:
    """The stored outcome of a provider call that raised: from the error's class and code only."""
    if isinstance(exc, ProviderUnreachable):
        return "timeout" if exc.code == "relay_timeout" else "unreachable"
    if exc.code == "no_cloud_key":
        return "no_cloud_key"
    if exc.code == "secret_blocked":
        return "secret_blocked"
    if _is_provider_reason(exc.code):
        return exc.code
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
        *,
        skip_local: bool = False,
    ) -> Routed:
        """Call the chain target of the task class; `skip_local` sends the call to the cloud target instead."""
        temperature = self._temperatures.get(task_class)

        def call(provider: Provider) -> Completion:
            if isinstance(provider, CountedProvider):
                return with_temperature(provider.complete_counted, temperature, system, user)
            text = with_temperature(provider.complete, temperature, system, user)
            return Completion(text=text, usage=None)

        return self._call(task_class, call, skip_local=skip_local)

    def route_vision(
        self,
        task_class: str,
        system: str,
        user: str,
        images: Sequence[ImageInput],
        *,
        skip_local: bool = False,
    ) -> Routed:
        """Like `route`, but the target must take images; a text-only target is refused."""
        temperature = self._temperatures.get(task_class)
        return self._call(
            task_class,
            lambda provider: with_temperature(
                require_vision(provider).complete_vision, temperature, system, user, images
            ),
            needs_vision=True,
            skip_local=skip_local,
        )

    def _call(
        self,
        task_class: str,
        call: Callable[[Provider], Completion],
        *,
        needs_vision: bool = False,
        skip_local: bool = False,
    ) -> Routed:
        """Call the target provider once; a ProviderError becomes RouteExhausted."""
        target = self.target_of(task_class)
        if skip_local:
            target = CLOUD_TARGET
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
                completion = call(provider)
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
        return Routed(reply=completion.text, engine=target, usage=completion.usage)


def _targets_from_chains(cfg: Config) -> dict[str, str]:
    """Task class -> target for every class in TASK_CLASSES: the engine of the first tier its chain calls.

    With local_enabled false the local tiers are dropped, so every class targets "cloud". A chain
    or config that does not load raises RoutingError from the model_routing checks.
    """
    routing = load_routing(cfg)
    require_classes(routing, TASK_CLASSES)
    return {task_class: resolve_chain(routing, task_class)[0].engine for task_class in TASK_CLASSES}


def _temperatures(cfg: Config) -> dict[str, float]:
    """Task class -> temperature for each class that sets one in [temperature]; unset classes are absent."""
    table = cfg.sections.get(TEMPERATURE_SECTION, {})
    return {
        task_class: float(value)
        for task_class, value in table.items()
        if value != TEMPERATURE_UNSET
    }


def build_router(cfg: Config, relay: CoreClient) -> Router:
    """Build the Router from the model chains and the two client providers, local and cloud, over `relay`."""
    providers: dict[str, Provider] = {
        LOCAL_TARGET: ClientProvider(cfg, relay, LOCAL_TARGET),
        CLOUD_TARGET: ClientProvider(cfg, relay, CLOUD_TARGET),
    }
    return Router(_targets_from_chains(cfg), providers, logger.info, _temperatures(cfg))
