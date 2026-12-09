"""Router: chain order, policy skips, cap and failure fall-through, answering provider, build_router."""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

import pytest
from fakes.fake_provider import FakeProvider
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.providers import anthropic
from kata_worker.providers import router as router_module
from kata_worker.providers.addon_cloud import CLOUD_KIND
from kata_worker.providers.base import (
    Completion,
    ImageInput,
    ProviderAttempt,
    ProviderError,
    ProviderUnreachable,
)
from kata_worker.core_client import CoreError, RelayCallState
from kata_worker.providers.breaker import CircuitBreaker
from kata_worker.providers.cost import LedgerAfterCallError, capped
from kata_worker.providers.guard import SecretBlocked, guarded
from kata_worker.providers.policy import Policy, PolicyError
from kata_worker.providers.relay import RelayProvider
from kata_worker.providers.router import (
    Routed,
    RouteExhausted,
    Router,
    RoutingError,
    build_router,
)
from kata_worker.user_context import current_job_user, get_task_class

SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."
CLOUD_REPLY = "cloud says"
LOCAL_REPLY = "local says"
MODEL = "claude-model"
EXPLAIN = "explain"
AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP"


class FakeLedger:
    """In-memory ledger holding today's spend."""

    def __init__(self, spent: int = 0) -> None:
        self.spent = spent
        self.reads = 0

    def record_usage(self, micro_usd: int) -> None:
        self.spent += micro_usd

    def usage_today(self) -> int:
        self.reads += 1
        return self.spent


TOKEN = {"KATA_ANTHROPIC_API_KEY": "test-key"}


def _config() -> Config:
    return load_config(EXAMPLE_PATH, env={})


def _local(script: list[str | ProviderError] | None = None) -> FakeProvider:
    return FakeProvider(name="local", script=script or [LOCAL_REPLY])


def _cloud(script: list[str | ProviderError] | None = None) -> FakeProvider:
    return FakeProvider(name="anthropic", is_cloud=True, script=script or [CLOUD_REPLY])


def _router(
    chains: dict[str, tuple[str, ...]],
    providers: dict[str, Any],
    cloud: bool = True,
    log: list[str] | None = None,
    breaker: CircuitBreaker | None = None,
) -> Router:
    sink = log if log is not None else []
    policy = Policy.from_config(_config(), TOKEN if cloud else {})
    return Router(chains, providers, policy, sink.append, breaker=breaker)


class FakeClock:
    """A clock the test moves by hand: `now` is read by the breaker, `advance` moves it."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


COOLDOWN_SECONDS = 120.0
UNREACHABLE = "connection refused"


class _UnavailableProvider(FakeProvider):
    """A provider that reports itself unusable; the router must skip it without a call."""

    def is_available(self) -> bool:
        return False


def test_first_success_wins_and_later_provider_never_called() -> None:
    local, cloud = _local(), _cloud()
    router = _router({EXPLAIN: ("local", "anthropic")}, {"local": local, "anthropic": cloud})
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=LOCAL_REPLY, provider="local")
    assert cloud.calls == []


def test_policy_disallowed_cloud_is_skipped_without_call() -> None:
    local, cloud = _local(), _cloud()
    router = _router(
        {EXPLAIN: ("anthropic", "local")},
        {"local": local, "anthropic": cloud},
        cloud=False,
    )
    assert router.route(EXPLAIN, SYSTEM, USER).provider == "local"
    assert cloud.calls == []


def test_over_cap_cloud_falls_to_local() -> None:
    cfg = _config()
    cloud = capped(_cloud(), FakeLedger(spent=2_000_000), MODEL, cfg, lambda _: None)
    log: list[str] = []
    router = _router(
        {EXPLAIN: ("anthropic", "local")}, {"local": _local(), "anthropic": cloud}, log=log
    )
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=LOCAL_REPLY, provider="local")
    assert "provider anthropic failed: CapReached" in " ".join(log)


def test_failing_provider_falls_to_next() -> None:
    cloud = _cloud()
    log: list[str] = []
    router = _router(
        {EXPLAIN: ("local", "anthropic")},
        {"local": _local([ProviderError("boom")]), "anthropic": cloud},
        log=log,
    )
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=CLOUD_REPLY, provider="anthropic")
    assert log == [
        "route explain: provider local failed: ProviderError (provider_unavailable)",
        "route explain: answered by anthropic",
    ]


def test_unusable_reply_falls_to_next_provider() -> None:
    def _require_known_reply(reply: str) -> None:
        if reply != CLOUD_REPLY:
            raise ProviderError("unusable reply", code="model_error")

    log: list[str] = []
    router = _router(
        {EXPLAIN: ("local", "anthropic")},
        {"local": _local(["not json"]), "anthropic": _cloud()},
        log=log,
    )
    assert router.route(EXPLAIN, SYSTEM, USER, validate=_require_known_reply) == Routed(
        reply=CLOUD_REPLY, provider="anthropic"
    )
    assert log == [
        "route explain: provider local failed: ProviderError (model_error)",
        "route explain: answered by anthropic",
    ]


def test_unusable_reply_from_every_provider_exhausts_with_model_error_attempts() -> None:
    def _require_known_reply(reply: str) -> None:
        raise ProviderError("unusable reply", code="model_error")

    router = _router(
        {EXPLAIN: ("local", "anthropic")},
        {"local": _local(["not json"]), "anthropic": _cloud()},
    )
    with pytest.raises(RouteExhausted) as excinfo:
        router.route(EXPLAIN, SYSTEM, USER, validate=_require_known_reply)
    assert excinfo.value.attempts == (
        ProviderAttempt("local", "model_error"),
        ProviderAttempt("anthropic", "model_error"),
    )


def test_local_failure_falls_to_allowed_cloud_with_room() -> None:
    inner = _cloud()
    cloud = capped(inner, FakeLedger(spent=0), MODEL, _config(), lambda _: None)
    router = _router(
        {EXPLAIN: ("local", "anthropic")},
        {"local": _local([ProviderError("boom")]), "anthropic": cloud},
    )
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=CLOUD_REPLY, provider="anthropic")
    assert len(inner.calls) == 1


def test_local_failure_with_cloud_disallowed_exhausts_without_cloud_call() -> None:
    inner = _cloud()
    router = _router(
        {EXPLAIN: ("local", "anthropic")},
        {"local": _local([ProviderError("boom")]), "anthropic": inner},
        cloud=False,
    )
    with pytest.raises(RouteExhausted) as info:
        router.route(EXPLAIN, SYSTEM, USER)
    assert str(info.value) == (
        "route exhausted for explain: local=ProviderError, anthropic=skipped"
    )
    assert inner.calls == []


def test_local_failure_with_cloud_over_cap_exhausts_without_cloud_call() -> None:
    inner = _cloud()
    cloud = capped(inner, FakeLedger(spent=2_000_000), MODEL, _config(), lambda _: None)
    router = _router(
        {EXPLAIN: ("local", "anthropic")},
        {"local": _local([ProviderError("boom")]), "anthropic": cloud},
    )
    with pytest.raises(RouteExhausted) as info:
        router.route(EXPLAIN, SYSTEM, USER)
    assert str(info.value) == (
        "route exhausted for explain: local=ProviderError, anthropic=CapReached"
    )
    assert inner.calls == []


def test_secret_blocked_cloud_falls_to_local() -> None:
    inner = _cloud()
    cloud = guarded(inner, lambda _: None)
    router = _router({EXPLAIN: ("anthropic", "local")}, {"local": _local(), "anthropic": cloud})
    assert router.route(EXPLAIN, SYSTEM, f"key {AWS_KEY} end").provider == "local"
    assert inner.calls == []


def test_secret_blocked_cloud_raises_secret_blocked() -> None:
    cloud = guarded(_cloud(), lambda _: None)
    with pytest.raises(SecretBlocked):
        cloud.complete(SYSTEM, f"key {AWS_KEY} end")


def test_exhausted_names_skipped_and_failed_only() -> None:
    router = _router(
        {EXPLAIN: ("local", "anthropic")},
        {"local": _local([ProviderError("secret text")])},
    )
    with pytest.raises(RouteExhausted) as info:
        router.route(EXPLAIN, SYSTEM, USER)
    assert str(info.value) == (
        "route exhausted for explain: local=ProviderError, anthropic=skipped"
    )
    assert "secret text" not in str(info.value)


def test_answering_provider_logged_once() -> None:
    log: list[str] = []
    router = _router({EXPLAIN: ("anthropic",)}, {"anthropic": _cloud()}, log=log)
    assert router.route(EXPLAIN, SYSTEM, USER).provider == "anthropic"
    assert [line for line in log if "answered by" in line] == [
        "route explain: answered by anthropic"
    ]


def test_no_implicit_local_fallback_when_absent_from_chain() -> None:
    local = _local()
    router = _router(
        {EXPLAIN: ("anthropic",)}, {"local": local, "anthropic": _cloud([ProviderError("down")])}
    )
    with pytest.raises(RouteExhausted):
        router.route(EXPLAIN, SYSTEM, USER)
    assert local.calls == []


def test_unknown_task_class_raises_policy_error() -> None:
    router = _router({EXPLAIN: ("local",)}, {"local": _local()})
    with pytest.raises(PolicyError):
        router.route("nope", SYSTEM, USER)


@pytest.mark.parametrize(
    "chains",
    [
        {"nope": ("local",)},
        {EXPLAIN: ()},
        {EXPLAIN: ("bogus",)},
    ],
)
def test_bad_config_raises_routing_error(chains: dict[str, tuple[str, ...]]) -> None:
    with pytest.raises(RoutingError):
        _router(chains, {"local": _local()})


def test_build_router_unknown_class_in_config_raises() -> None:
    base = _config()
    routing = {**base.sections["routing"], "nope": "local"}
    cfg = Config(sections={**base.sections, "routing": routing})
    with pytest.raises(RoutingError):
        build_router(cfg, FakeLedger(), {}, lambda _: None, lambda _: None)


def test_build_router_without_key_gives_local_only_chain(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(router_module, "build_local", lambda _cfg, _log: _local())
    log: list[str] = []
    router = build_router(_config(), FakeLedger(), {}, lambda _: None, log.append)
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=LOCAL_REPLY, provider="local")
    assert log == ["route explain: answered by local"]


def test_build_router_missing_task_class_raises() -> None:
    base = _config()
    routing = {k: v for k, v in base.sections["routing"].items() if k != EXPLAIN}
    cfg = Config(sections={**base.sections, "routing": routing})
    with pytest.raises(RoutingError):
        build_router(cfg, FakeLedger(), {}, lambda _: None, lambda _: None)


def test_build_router_guard_runs_before_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(router_module, "build_local", lambda _cfg, _log: _local())
    cfg = _config()
    key_env = str(cfg.get("provider_anthropic", "api_key_env"))
    ledger = FakeLedger()
    routing = {**cfg.sections["routing"], EXPLAIN: "anthropic,local"}
    cfg = Config(sections={**cfg.sections, "routing": routing})
    log: list[str] = []
    router = build_router(cfg, ledger, {key_env: "test-key"}, lambda _: None, log.append)
    assert router.route(EXPLAIN, SYSTEM, f"key {AWS_KEY} end").provider == "local"
    assert "route explain: provider anthropic failed: SecretBlocked (provider_unavailable)" in log
    assert ledger.reads == 0


def _cloud_only_config() -> Config:
    base = _config()
    verdicts = {**base.sections["local_capability"], EXPLAIN: "cloud-only"}
    return Config(sections={**base.sections, "local_capability": verdicts})


def test_cloud_only_class_never_calls_local() -> None:
    local, cloud = _local(), _cloud()
    log: list[str] = []
    policy = Policy.from_config(_cloud_only_config(), TOKEN)
    router = Router(
        {EXPLAIN: ("local", "anthropic")}, {"local": local, "anthropic": cloud}, policy, log.append
    )
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=CLOUD_REPLY, provider="anthropic")
    assert local.calls == []
    assert "route explain: answered by anthropic" in log


def test_cloud_only_class_without_token_exhausts_without_any_call() -> None:
    local, cloud = _local(), _cloud()
    policy = Policy.from_config(_cloud_only_config(), {})
    router = Router(
        {EXPLAIN: ("local", "anthropic")}, {"local": local, "anthropic": cloud}, policy, [].append
    )
    with pytest.raises(RouteExhausted, match="local=skipped, anthropic=skipped"):
        router.route(EXPLAIN, SYSTEM, USER)
    assert local.calls == []
    assert cloud.calls == []


OPENAI = "openai"
OPENAI_TOKEN = {"KATA_OPENAI_API_KEY": "test-key"}
OPENAI_REPLY = "openai says"
OPENAI_MODEL = "gpt-literal"


def _openai_config(chain: str, cloud_target: str | None = None) -> Config:
    """Host config: openai allowed for EXPLAIN with a literal model name; EXPLAIN chain set to chain."""
    base = _config()
    sections = dict(base.sections)
    sections["routing"] = {**base.sections["routing"], EXPLAIN: chain}
    sections["provider_openai"] = {
        **base.sections["provider_openai"],
        "task_classes": EXPLAIN,
        "model_name": OPENAI_MODEL,
    }
    if cloud_target is not None:
        sections["models"] = {**base.sections["models"], "cloud": cloud_target}
    return Config(sections=sections)


def _openai_fake() -> FakeProvider:
    return FakeProvider(name=OPENAI, is_cloud=True, script=[OPENAI_REPLY])


def test_build_router_generic_cloud_routes_to_openai_with_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(router_module, "build_local", lambda _cfg, _log: _local())
    openai = _openai_fake()
    monkeypatch.setattr(router_module, "build_openai", lambda *_args: openai)
    log: list[str] = []
    cfg = _openai_config("cloud", cloud_target=OPENAI)
    router = build_router(cfg, FakeLedger(), OPENAI_TOKEN, lambda _: None, log.append)
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=OPENAI_REPLY, provider=OPENAI)
    assert openai.calls == [(SYSTEM, USER)]
    assert log == ["route explain: answered by openai"]


def test_build_router_literal_model_name_routes_to_openai_with_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(router_module, "build_local", lambda _cfg, _log: _local())
    openai = _openai_fake()
    monkeypatch.setattr(router_module, "build_openai", lambda *_args: openai)
    cfg = _openai_config(f"{OPENAI_MODEL},local")
    router = build_router(cfg, FakeLedger(), OPENAI_TOKEN, lambda _: None, lambda _: None)
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=OPENAI_REPLY, provider=OPENAI)
    assert openai.calls == [(SYSTEM, USER)]


def test_build_router_openai_without_token_is_skipped(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(router_module, "build_local", lambda _cfg, _log: _local())
    log: list[str] = []
    cfg = _openai_config(f"{OPENAI_MODEL},local")
    router = build_router(cfg, FakeLedger(), {}, lambda _: None, log.append)
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=LOCAL_REPLY, provider="local")
    assert log == [
        "route explain: openai=skipped (not configured)",
        "route explain: answered by local",
    ]


class _RefusedWriteLedger:
    """A ledger whose spend write is refused after the cloud call (the core answers 403)."""

    def record_usage(self, micro_usd: int) -> None:
        raise CoreError("POST /jobs/7/usage -> 403")

    def usage_today(self) -> int:
        return 0


def test_refused_spend_write_after_cloud_call_is_not_retried_on_next_cloud_provider() -> None:
    anthropic = _cloud()
    openai = _openai_fake()
    cfg = _openai_config("anthropic,openai")
    policy = Policy.from_config(cfg, {**TOKEN, **OPENAI_TOKEN})
    capped_anthropic = capped(
        anthropic, _RefusedWriteLedger(), "claude-haiku-5-5", cfg, lambda _: None
    )
    router = Router(
        {EXPLAIN: ("anthropic", OPENAI)},
        {"anthropic": capped_anthropic, OPENAI: openai},
        policy,
        lambda _: None,
    )
    with pytest.raises(LedgerAfterCallError):
        router.route(EXPLAIN, SYSTEM, USER)
    assert anthropic.calls == [(SYSTEM, USER)]
    assert openai.calls == []


def _unreachable_local_chain(
    local: FakeProvider, cloud: FakeProvider, clock: FakeClock, log: list[str]
) -> Router:
    breaker = CircuitBreaker(cooldown_seconds=COOLDOWN_SECONDS, clock=clock)
    return _router(
        {EXPLAIN: ("local", "anthropic")},
        {"local": local, "anthropic": cloud},
        log=log,
        breaker=breaker,
    )


def test_unreachable_provider_called_once_per_cooldown_while_cloud_answers_each_job() -> None:
    clock = FakeClock()
    local = _local([ProviderUnreachable(UNREACHABLE)])
    cloud = _cloud([CLOUD_REPLY, CLOUD_REPLY, CLOUD_REPLY])
    router = _unreachable_local_chain(local, cloud, clock, [])
    for _ in range(3):
        assert router.route(EXPLAIN, SYSTEM, USER) == Routed(
            reply=CLOUD_REPLY, provider="anthropic"
        )
    assert len(local.calls) == 1


def test_unreachable_provider_is_called_again_after_cooldown() -> None:
    clock = FakeClock()
    local = _local([ProviderUnreachable(UNREACHABLE), LOCAL_REPLY])
    cloud = _cloud([CLOUD_REPLY, CLOUD_REPLY])
    router = _unreachable_local_chain(local, cloud, clock, [])
    router.route(EXPLAIN, SYSTEM, USER)
    clock.advance(COOLDOWN_SECONDS)
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=LOCAL_REPLY, provider="local")
    assert len(local.calls) == 2


def test_healthy_provider_keeps_answering_while_breaker_is_closed() -> None:
    clock = FakeClock()
    local = _local([LOCAL_REPLY, LOCAL_REPLY, LOCAL_REPLY])
    cloud = _cloud()
    router = _unreachable_local_chain(local, cloud, clock, [])
    for _ in range(3):
        assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=LOCAL_REPLY, provider="local")
    assert cloud.calls == []


def test_plain_provider_error_does_not_trip_breaker() -> None:
    clock = FakeClock()
    local = _local([ProviderError("bad status"), LOCAL_REPLY])
    cloud = _cloud([CLOUD_REPLY])
    router = _unreachable_local_chain(local, cloud, clock, [])
    router.route(EXPLAIN, SYSTEM, USER)
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=LOCAL_REPLY, provider="local")
    assert len(local.calls) == 2


def test_breaker_never_skips_cloud_provider() -> None:
    clock = FakeClock()
    local = _local([LOCAL_REPLY, LOCAL_REPLY])
    cloud = _cloud([ProviderUnreachable(UNREACHABLE), CLOUD_REPLY])
    router = _router(
        {EXPLAIN: ("anthropic", "local")},
        {"local": local, "anthropic": cloud},
        breaker=CircuitBreaker(cooldown_seconds=COOLDOWN_SECONDS, clock=clock),
    )
    router.route(EXPLAIN, SYSTEM, USER)
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=CLOUD_REPLY, provider="anthropic")
    assert len(cloud.calls) == 2


def test_breaker_is_keyed_per_job_user() -> None:
    clock = FakeClock()
    local = _local([ProviderUnreachable(UNREACHABLE), LOCAL_REPLY])
    cloud = _cloud([CLOUD_REPLY])
    router = _unreachable_local_chain(local, cloud, clock, [])
    with current_job_user(1):
        router.route(EXPLAIN, SYSTEM, USER)
    with current_job_user(2):
        assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=LOCAL_REPLY, provider="local")
    assert len(local.calls) == 2


def test_provider_reporting_unavailable_is_skipped_silently_without_call() -> None:
    local = _UnavailableProvider(name="local", script=[LOCAL_REPLY])
    cloud = _cloud()
    log: list[str] = []
    router = _router(
        {EXPLAIN: ("local", "anthropic")}, {"local": local, "anthropic": cloud}, log=log
    )
    assert router.route(EXPLAIN, SYSTEM, USER) == Routed(reply=CLOUD_REPLY, provider="anthropic")
    assert local.calls == []
    assert log == ["route explain: answered by anthropic"]


def test_provider_missing_from_providers_is_logged_as_not_configured() -> None:
    log: list[str] = []
    router = _router({EXPLAIN: ("anthropic", "local")}, {"local": _local()}, log=log)
    assert router.route(EXPLAIN, SYSTEM, USER).provider == "local"
    assert "route explain: anthropic=skipped (not configured)" in log


def test_provider_refused_by_policy_is_logged_as_class_not_allowed() -> None:
    cloud = _cloud()
    log: list[str] = []
    router = _router(
        {EXPLAIN: ("anthropic", "local")},
        {"local": _local(), "anthropic": cloud},
        cloud=False,
        log=log,
    )
    assert router.route(EXPLAIN, SYSTEM, USER).provider == "local"
    assert "route explain: anthropic=skipped (class not allowed)" in log
    assert cloud.calls == []


def test_routed_model_is_the_answering_providers_model_name() -> None:
    cloud = FakeProvider(
        name="anthropic", is_cloud=True, model_name="claude-haiku-5-5", script=[CLOUD_REPLY]
    )
    router = _router({EXPLAIN: ("anthropic",)}, {"anthropic": cloud})
    assert router.route(EXPLAIN, SYSTEM, USER).model == "claude-haiku-5-5"


def test_routed_model_is_the_local_model_name_when_local_answers() -> None:
    local = FakeProvider(name="local", is_cloud=False, model_name="kata-l", script=[LOCAL_REPLY])
    router = _router({EXPLAIN: ("local",)}, {"local": local}, cloud=False)
    assert router.route(EXPLAIN, SYSTEM, USER).model == "kata-l"


class _TextOnlyProvider:
    """A provider with no model name and no image support, like the relay."""

    name = "local"
    is_cloud = False

    def complete(self, system: str, user: str, temperature: float | None = None) -> str:
        return LOCAL_REPLY


def test_routed_model_is_empty_when_provider_has_no_model_name() -> None:
    router = _router({EXPLAIN: ("local",)}, {"local": _TextOnlyProvider()}, cloud=False)
    routed = router.route(EXPLAIN, SYSTEM, USER)
    assert routed.reply == LOCAL_REPLY
    assert routed.model == ""


JOB_USER = 7
OVER_CAP_MICRO_USD = 10**12


class _AddonCore:
    """Core client for build_router: only the cloud relay presence answers; any other call fails the test."""

    def __init__(self, present: bool) -> None:
        self._present = present
        self.presence_asked: list[str] = []

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int:
        raise AssertionError("no relay call expected: the cloud key is absent")

    def poll_relay_call(self, job_id: int, user_id: int) -> object:
        raise AssertionError("no relay poll expected: the cloud key is absent")

    def relay_presence_checked(self, user_id: int, kind: str) -> bool:
        self.presence_asked.append(kind)
        return self._present

    def record_addon_usage(self, model: str, usage: object) -> None:
        raise AssertionError("no usage record expected: no add-on call was made")


def _chain_config(chain: str) -> Config:
    base = _config()
    routing = {**base.sections["routing"], EXPLAIN: chain}
    return Config(sections={**base.sections, "routing": routing})


def test_build_router_mounts_addon_with_relay_client(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(router_module, "build_local", lambda _cfg, _log: _local())
    core = _AddonCore(present=False)
    log: list[str] = []
    router = build_router(
        _chain_config("anthropic_addon"), FakeLedger(), {}, lambda _: None, log.append, relay=core
    )
    with current_job_user(JOB_USER), pytest.raises(RouteExhausted) as info:
        router.route(EXPLAIN, SYSTEM, USER)
    assert info.value.code == "no_cloud_key"
    assert core.presence_asked == [CLOUD_KIND]
    assert not any("class not allowed" in line for line in log)


def test_build_router_without_relay_client_leaves_addon_absent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(router_module, "build_local", lambda _cfg, _log: _local())
    log: list[str] = []
    router = build_router(
        _chain_config("anthropic_addon"), FakeLedger(), {}, lambda _: None, log.append, relay=None
    )
    with pytest.raises(RouteExhausted):
        router.route(EXPLAIN, SYSTEM, USER)
    assert "route explain: anthropic_addon=skipped (not configured)" in log


def test_addon_without_cloud_key_falls_to_server_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(router_module, "build_local", lambda _cfg, _log: _local())
    monkeypatch.setattr(anthropic, "build_cloud", lambda *_args: _cloud())
    core = _AddonCore(present=False)
    router = build_router(
        _chain_config("anthropic_addon,anthropic"),
        FakeLedger(),
        TOKEN,
        lambda _: None,
        lambda _line: None,
        relay=core,
    )
    with current_job_user(JOB_USER):
        routed = router.route(EXPLAIN, SYSTEM, USER)
    assert (routed.reply, routed.provider) == (CLOUD_REPLY, "anthropic")
    assert core.presence_asked == [CLOUD_KIND]


def test_addon_then_server_key_over_cap_exhausts_without_cloud_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(router_module, "build_local", lambda _cfg, _log: _local())
    inner = _cloud()
    monkeypatch.setattr(anthropic, "AnthropicProvider", lambda _cfg, _env: inner)
    core = _AddonCore(present=False)
    router = build_router(
        _chain_config("anthropic_addon,anthropic"),
        FakeLedger(spent=OVER_CAP_MICRO_USD),
        TOKEN,
        lambda _: None,
        lambda _line: None,
        relay=core,
    )
    with current_job_user(JOB_USER), pytest.raises(RouteExhausted) as info:
        router.route(EXPLAIN, SYSTEM, USER)
    assert "anthropic=CapReached" in str(info.value)
    assert inner.calls == []


@dataclass
class _TaskClassSpy(FakeProvider):
    """A vision provider that records the task class seen inside each image call."""

    task_classes: list[str] = field(default_factory=list)

    def complete_vision(self, system: str, user: str, images: Sequence[ImageInput]) -> Completion:
        self.task_classes.append(get_task_class())
        return super().complete_vision(system, user, images)


class _RelayRecorder:
    """A relay client that records each queued request and answers with a neutral result."""

    def __init__(self) -> None:
        self.requests: list[str] = []

    def relay_presence(self, user_id: int) -> bool:
        return True

    def enqueue_relay_call(self, user_id: int, request: str) -> int:
        self.requests.append(request)
        return 1

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState:
        answer = json.dumps({"v": 2, "engine": "local", "text": LOCAL_REPLY, "usage": None})
        return RelayCallState(state="done", answer=answer)


def test_route_sends_the_routed_task_class_to_the_relay() -> None:
    client = _RelayRecorder()
    base = load_config(EXAMPLE_PATH, env={})
    sections = {
        **base.sections,
        "relay": {"timeout_seconds": 2.0, "max_tokens": 64},
        "provider_relay": {"task_classes": EXPLAIN},
    }
    config = Config(sections=sections)
    router = Router(
        {EXPLAIN: ("relay",)},
        {"relay": RelayProvider(config, client)},
        Policy.from_config(config, {}),
        lambda _line: None,
    )
    with current_job_user(JOB_USER):
        router.route(EXPLAIN, SYSTEM, USER)
    (request,) = client.requests
    assert json.loads(request)["task_class"] == EXPLAIN


def test_route_vision_sends_the_routed_task_class_to_the_provider() -> None:
    spy = _TaskClassSpy(name="local", vision=True, script=[LOCAL_REPLY])
    router = _router({EXPLAIN: ("local",)}, {"local": spy})
    with current_job_user(JOB_USER):
        router.route_vision(EXPLAIN, SYSTEM, USER, [("image/png", b"png-bytes")])
    assert spy.task_classes == [EXPLAIN]
