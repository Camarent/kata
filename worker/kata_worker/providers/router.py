"""Router: try the providers of one task class in the order the [routing] config lists them.

`Router.route` walks the chain of a task class. A provider missing from `providers`, or one the
policy does not allow for the class, is skipped without a call. A `ProviderError` (cost cap,
secret block, transport failure) is logged by name and the next provider is tried. The first
reply wins; `validate`, when given, checks that reply inside the walk, so a reply the caller
cannot use also counts as a failure and the next provider is tried. When every provider is
skipped or fails, `RouteExhausted` is raised. A local provider is a fallback only when the chain
lists it. `build_router` builds the providers from the config.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field

from kata_core.config import TEMPERATURE_SECTION, TEMPERATURE_UNSET, Config
from kata_core.jobs.failure import FailureCode, FailureOutcome

from kata_worker.providers import anthropic
from kata_worker.providers.base import (
    PROVIDER_UNAVAILABLE,
    TASK_CLASSES,
    AvailableProvider,
    ImageInput,
    Provider,
    ProviderAttempt,
    ProviderError,
    ProviderUnreachable,
    VisionProvider,
    require_vision,
    with_temperature,
)
from kata_worker.core_client import CoreClient
from kata_worker.providers.addon_cloud import build_addon_cloud
from kata_worker.providers.breaker import CircuitBreaker
from kata_worker.providers.cost import Ledger, LogSink
from kata_worker.providers.guard import AuditSink
from kata_worker.providers.models import RoutingError, resolve_entry
from kata_worker.providers.openai import build_openai
from kata_worker.providers.relay import RelayProvider
from kata_worker.providers.policy import PROVIDER_NAMES, Policy, PolicyError
from kata_worker.providers.scheduled import build_local
from kata_worker.user_context import current_task_class, get_job_user

ROUTING_SECTION = "routing"
SKIPPED = "skipped"
NO_VISION = "no_vision"
CHAIN_SEPARATOR = ","
BREAKER_SECTION = "provider_breaker"
BREAKER_COOLDOWN_KEY = "cooldown_seconds"


class RouteExhausted(ProviderError):
    """Every provider in the chain was skipped or failed. Names providers and reasons only.

    `no_vision` is true when every provider in the chain was text-only (no image support).
    `skipped_models` names the models of the providers skipped for lacking images (provider names
    for text-only ones), so the caller can say which model to change. `attempts` is the outcome
    of each provider in the chain, in chain order.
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
    """A reply, the name of the provider that answered it, and that provider's model name.

    `model` is empty when the answering provider has no configured model name (relay). It is
    metadata, not part of the answer, so equality compares the reply and the provider only.
    """

    reply: str
    provider: str
    model: str = field(default="", compare=False)


def _validate_chains(chains: Mapping[str, tuple[str, ...]]) -> None:
    for task_class, chain in chains.items():
        if task_class not in TASK_CLASSES:
            raise RoutingError(f"unknown task class: {task_class}")
        if not chain:
            raise RoutingError(f"empty provider chain for task class {task_class}")
        for name in chain:
            if name not in PROVIDER_NAMES:
                raise RoutingError(f"unknown provider {name} in chain for {task_class}")


def _configured_model(provider: Provider) -> str:
    """The model_name of a provider that matches the VisionProvider protocol; empty otherwise.

    A text-only provider, or a wrapper over a text-only inner that carries an empty model_name,
    gives empty string.
    """
    if isinstance(provider, VisionProvider):
        return provider.model_name
    return ""


def _model_label(provider: Provider) -> str:
    """The configured model name, or the provider name when it has none."""
    return _configured_model(provider) or provider.name


def _parse_chain(raw: str) -> tuple[str, ...]:
    return tuple(part.strip() for part in raw.split(CHAIN_SEPARATOR) if part.strip())


def _temperatures(cfg: Config) -> dict[str, float]:
    """Task class -> temperature for each class that sets one in [temperature]; unset classes are absent."""
    table = cfg.sections.get(TEMPERATURE_SECTION, {})
    return {
        task_class: float(value)
        for task_class, value in table.items()
        if value != TEMPERATURE_UNSET
    }


class Router:
    """Routes one task class through its provider chain. Built with `build_router` or directly."""

    def __init__(
        self,
        chains: Mapping[str, tuple[str, ...]],
        providers: Mapping[str, Provider],
        policy: Policy,
        log: LogSink,
        breaker: CircuitBreaker | None = None,
        temperatures: Mapping[str, float] | None = None,
    ) -> None:
        _validate_chains(chains)
        self._chains = dict(chains)
        self._providers = dict(providers)
        self._policy = policy
        self._log = log
        # No breaker: a local provider that fails is retried on every job, as before.
        self._breaker = breaker
        # Task class -> temperature; a class absent here sends no temperature field.
        self._temperatures = dict(temperatures or {})

    def route(
        self,
        task_class: str,
        system: str,
        user: str,
        validate: Callable[[str], None] | None = None,
    ) -> Routed:
        temperature = self._temperatures.get(task_class)
        with current_task_class(task_class):
            return self._walk(
                task_class,
                lambda provider: with_temperature(provider.complete, temperature, system, user),
                validate=validate,
            )

    def route_vision(
        self, task_class: str, system: str, user: str, images: Sequence[ImageInput]
    ) -> Routed:
        """Like `route`, but only providers that take images answer; text-only ones are skipped."""
        temperature = self._temperatures.get(task_class)
        with current_task_class(task_class):
            return self._walk(
                task_class,
                lambda provider: (
                    with_temperature(
                        require_vision(provider).complete_vision, temperature, system, user, images
                    ).text
                ),
                can_answer=lambda provider: (
                    isinstance(provider, VisionProvider) and provider.vision
                ),
            )

    def _breaker_key(self, provider: Provider) -> tuple[str, int | None]:
        """Provider name plus the job owner, so one user's failure does not skip another user."""
        return (provider.name, get_job_user())

    def _is_skipped_silently(self, provider: Provider) -> bool:
        """True when the provider says it is unavailable or its breaker is open. Cloud is never skipped here."""
        if isinstance(provider, AvailableProvider) and not provider.is_available():
            return True
        if self._breaker is None or provider.is_cloud:
            return False
        return self._breaker.is_open(self._breaker_key(provider))

    def _trip(self, provider: Provider) -> None:
        """Open the breaker of an unreachable provider. Cloud has no breaker."""
        if self._breaker is not None and not provider.is_cloud:
            self._breaker.trip(self._breaker_key(provider))

    def _walk(
        self,
        task_class: str,
        call: Callable[[Provider], str],
        can_answer: Callable[[Provider], bool] = lambda _provider: True,
        validate: Callable[[str], None] | None = None,
    ) -> Routed:
        """Try the chain in order: first usable reply wins. Skips, failures and unsuited providers are logged.

        `validate` checks a reply before it wins; a ProviderError from it is handled like a provider
        failure, so the next provider in the chain is tried.
        """
        if task_class not in TASK_CLASSES:
            raise PolicyError(f"unknown task class: {task_class}")
        # Each outcome: (text for the message, True when the provider was skipped for lacking vision).
        outcomes: list[tuple[str, bool]] = []
        refused_models: list[str] = []
        # The reason code of the first provider that failed; the chain's first failure names the job's reason.
        failure_codes: list[FailureCode] = []
        # One entry per provider in chain order: the stored outcome, never message text.
        attempts: list[ProviderAttempt] = []
        for name in self._chains.get(task_class, ()):
            provider = self._providers.get(name)
            if provider is None:
                outcomes.append((f"{name}={SKIPPED}", False))
                attempts.append(ProviderAttempt(name, "not_configured"))
                self._log(f"route {task_class}: {name}={SKIPPED} (not configured)")
                continue
            if not self._policy.allows(provider, task_class):
                outcomes.append((f"{name}={SKIPPED}", False))
                attempts.append(ProviderAttempt(name, "class_not_allowed"))
                self._log(f"route {task_class}: {name}={SKIPPED} (class not allowed)")
                continue
            if self._is_skipped_silently(provider):
                outcomes.append((f"{name}={SKIPPED}", False))
                attempts.append(ProviderAttempt(name, "skipped"))
                continue
            if not can_answer(provider):
                outcomes.append((f"{name}={NO_VISION}", True))
                attempts.append(ProviderAttempt(name, "no_vision"))
                refused_models.append(_model_label(provider))
                self._log(f"route {task_class}: {name}={NO_VISION}")
                continue
            try:
                reply = call(provider)
                if validate is not None:
                    validate(reply)
            except ProviderError as exc:
                kind = type(exc).__name__
                if isinstance(exc, ProviderUnreachable):
                    self._trip(provider)
                failure_codes.append(exc.code)
                outcomes.append((f"{name}={kind}", False))
                attempts.append(ProviderAttempt(name, _failure_outcome(exc)))
                self._log(f"route {task_class}: provider {name} failed: {kind} ({exc.code})")
                continue
            self._log(f"route {task_class}: answered by {name}")
            return Routed(reply=reply, provider=name, model=_configured_model(provider))
        no_vision = bool(outcomes) and all(refused for _, refused in outcomes)
        raise RouteExhausted(
            f"route exhausted for {task_class}: {', '.join(text for text, _ in outcomes)}",
            no_vision=no_vision,
            skipped_models=tuple(refused_models),
            code=failure_codes[0] if failure_codes else PROVIDER_UNAVAILABLE,
            attempts=tuple(attempts),
        )


def _failure_outcome(exc: ProviderError) -> FailureOutcome:
    """The stored outcome of a provider call that raised: from the error's class and code only."""
    if isinstance(exc, ProviderUnreachable):
        return "timeout" if exc.code == "relay_timeout" else "unreachable"
    if exc.code == "no_cloud_key":
        return "no_cloud_key"
    return "model_error"


def _build_providers(
    cfg: Config,
    ledger: Ledger,
    env: Mapping[str, str],
    audit: AuditSink,
    log: LogSink,
    relay: CoreClient | None,
) -> dict[str, Provider]:
    providers: dict[str, Provider] = {"local": build_local(cfg, log)}
    cloud = anthropic.build_cloud(cfg, ledger, env, audit, log)
    # No key: the cloud provider is absent, so the router skips it without a call.
    if cloud is not None:
        providers[cloud.name] = cloud
    # No core client (no relay wired) or no add-on section: the add-on provider is absent.
    addon = build_addon_cloud(cfg, relay, audit)
    if addon is not None:
        providers[addon.name] = addon
    openai = build_openai(cfg, ledger, env, audit, log)
    if openai is not None:
        providers[openai.name] = openai
    # No core client (no relay wired): the relay provider is absent, so the router skips it.
    if relay is not None:
        providers[RelayProvider.name] = RelayProvider(cfg, relay)
    return providers


def build_router(
    cfg: Config,
    ledger: Ledger,
    env: Mapping[str, str],
    audit: AuditSink,
    log: LogSink,
    *,
    relay: CoreClient | None = None,
) -> Router:
    """Build the Router from [routing], the providers and the policy. Cloud calls are guarded.

    `relay` is the core client the relay provider calls; without it the relay provider is absent.
    """
    routing = cfg.sections.get(ROUTING_SECTION)
    if routing is None:
        raise RoutingError(f"no [{ROUTING_SECTION}] section in config")
    missing = [task_class for task_class in TASK_CLASSES if task_class not in routing]
    if missing:
        raise RoutingError(f"no chain in [{ROUTING_SECTION}] for task class: {', '.join(missing)}")
    chains = {
        task_class: tuple(
            resolve_entry(cfg, entry)
            for entry in _parse_chain(str(cfg.get(ROUTING_SECTION, task_class)))
        )
        for task_class in routing
    }
    policy = Policy.from_config(cfg, env)
    breaker = CircuitBreaker(
        cooldown_seconds=float(cfg.get(BREAKER_SECTION, BREAKER_COOLDOWN_KEY)),
        clock=time.monotonic,
    )
    return Router(
        chains,
        _build_providers(cfg, ledger, env, audit, log, relay),
        policy,
        log,
        breaker=breaker,
        temperatures=_temperatures(cfg),
    )
