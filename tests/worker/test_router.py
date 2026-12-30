"""Router: the task class goes to its one target, is called once, and a failure becomes RouteExhausted."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.core_client import CoreClient
from kata_worker.providers.base import (
    Completion,
    ImageInput,
    ProviderError,
    ProviderUnreachable,
    Provider,
    TokenUsage,
)
from kata_worker.providers.client import ClientProvider
from kata_worker.providers.router import (
    Routed,
    RouteExhausted,
    Router,
    RoutingError,
    _temperatures,
    build_router,
)
from kata_worker.user_context import current_job_user, get_task_class

EXPLAIN = "explain"
VISION = "vision"
SCAN_CLASSIFY = "scan_classify"
SCAN_EXTRACT = "scan_extract"
SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."
JOB_USER = 7


class _TemperatureSpy(FakeProvider):
    """Records the temperature each complete() call carries, and the task class it ran under."""

    def __init__(self, name: str, script: list[str | ProviderError]) -> None:
        super().__init__(name=name, script=script)
        self.temperatures: list[float | None] = []
        self.task_classes: list[str | None] = []

    def complete(  # type: ignore[override]  # the spy takes the temperature the router passes
        self, system: str, user: str, temperature: float | None = None
    ) -> str:
        self.temperatures.append(temperature)
        self.task_classes.append(get_task_class())
        return super().complete(system, user)


class _VisionSpy(FakeProvider):
    """Records the task class each complete_vision() call ran under."""

    def __init__(self, name: str, script: list[str | ProviderError]) -> None:
        super().__init__(name=name, script=script, vision=True)
        self.task_classes: list[str | None] = []

    def complete_vision(self, system: str, user: str, images: Sequence[ImageInput]) -> Completion:
        self.task_classes.append(get_task_class())
        return super().complete_vision(system, user, images)


class _RelayAbsent:
    """A relay with no local presence: every queued call would fail, so the router must stop at presence."""

    def relay_presence(self, user_id: int, kind: str) -> bool:
        return False

    def enqueue_relay_call(self, user_id: int, request: str, kind: str) -> int:
        raise AssertionError("no relay call expected: the target is absent")


def _router(targets: dict[str, str], providers: dict[str, Provider]) -> Router:
    return Router(targets, providers, [].append)


def test_local_target_answers_from_the_local_provider_only() -> None:
    local = FakeProvider(name="local", script=["local reply"])
    cloud = FakeProvider(name="cloud", is_cloud=True, script=["cloud reply"])
    router = _router({EXPLAIN: "local"}, {"local": local, "cloud": cloud})

    routed = router.route(EXPLAIN, SYSTEM, USER)

    assert routed == Routed(reply="local reply", engine="local")
    assert local.calls == [(SYSTEM, USER)]
    assert cloud.calls == []


def test_cloud_target_answers_from_the_cloud_provider_only() -> None:
    local = FakeProvider(name="local", script=["local reply"])
    cloud = FakeProvider(name="cloud", is_cloud=True, script=["cloud reply"])
    router = _router({EXPLAIN: "cloud"}, {"local": local, "cloud": cloud})

    routed = router.route(EXPLAIN, SYSTEM, USER)

    assert routed == Routed(reply="cloud reply", engine="cloud")
    assert cloud.calls == [(SYSTEM, USER)]
    assert local.calls == []


def test_vision_class_targets_the_cloud_in_the_example_config() -> None:
    config = load_config(EXAMPLE_PATH, env={})
    router = build_router(config, cast(CoreClient, _RelayAbsent()))

    assert router.target_of(VISION) == "cloud"


def test_failing_target_is_called_once_and_becomes_route_exhausted() -> None:
    local = FakeProvider(name="local", script=[ProviderError("local down")])
    cloud = FakeProvider(name="cloud", is_cloud=True, script=["cloud reply"])
    router = _router({EXPLAIN: "local"}, {"local": local, "cloud": cloud})

    with pytest.raises(RouteExhausted) as excinfo:
        router.route(EXPLAIN, SYSTEM, USER)

    assert local.calls == [(SYSTEM, USER)]
    assert cloud.calls == []
    assert [(a.provider, a.outcome) for a in excinfo.value.attempts] == [("local", "model_error")]


def test_relay_offline_code_reaches_route_exhausted_code() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    local = ClientProvider(cfg, cast(Any, _RelayAbsent()), "local")
    router = _router({EXPLAIN: "local"}, {"local": local})

    with current_job_user(JOB_USER), pytest.raises(RouteExhausted) as excinfo:
        router.route(EXPLAIN, SYSTEM, USER)

    assert excinfo.value.code == "relay_offline"
    assert [(a.provider, a.outcome) for a in excinfo.value.attempts] == [("local", "unreachable")]


def test_timeout_target_maps_to_timeout_outcome() -> None:
    local = FakeProvider(
        name="local", script=[ProviderUnreachable("refused", code="relay_timeout")]
    )
    router = _router({EXPLAIN: "local"}, {"local": local})

    with pytest.raises(RouteExhausted) as excinfo:
        router.route(EXPLAIN, SYSTEM, USER)

    assert [(a.provider, a.outcome) for a in excinfo.value.attempts] == [("local", "timeout")]


def test_temperature_of_the_task_class_is_passed_to_the_target() -> None:
    local = _TemperatureSpy("local", script=["reply"])
    router = Router({EXPLAIN: "local"}, {"local": local}, [].append, temperatures={EXPLAIN: 0.2})

    router.route(EXPLAIN, SYSTEM, USER)

    assert local.temperatures == [0.2]


def test_scan_classify_and_extract_send_temperature_zero_from_the_example_config() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    local = _TemperatureSpy("local", script=["label", "fields"])
    router = Router(
        {SCAN_CLASSIFY: "local", SCAN_EXTRACT: "local"},
        {"local": local},
        [].append,
        temperatures=_temperatures(cfg),
    )

    router.route(SCAN_CLASSIFY, SYSTEM, USER)
    router.route(SCAN_EXTRACT, SYSTEM, USER)

    assert local.temperatures == [0.0, 0.0]


def test_scan_classify_host_temperature_wins_over_the_example_default() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    temperature = {**cfg.sections["temperature"], SCAN_CLASSIFY: 0.7}
    sections = {**cfg.sections, "temperature": temperature}
    local = _TemperatureSpy("local", script=["label"])
    router = Router(
        {SCAN_CLASSIFY: "local"},
        {"local": local},
        [].append,
        temperatures=_temperatures(Config(sections=sections)),
    )

    router.route(SCAN_CLASSIFY, SYSTEM, USER)

    assert local.temperatures == [0.7]


def test_task_class_without_a_temperature_sends_none() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    local = _TemperatureSpy("local", script=["reply"])
    router = Router(
        {EXPLAIN: "local"},
        {"local": local},
        [].append,
        temperatures=_temperatures(cfg),
    )

    router.route(EXPLAIN, SYSTEM, USER)

    assert local.temperatures == [None]


def test_provider_runs_under_the_routed_task_class() -> None:
    local = _TemperatureSpy("local", script=["reply"])
    router = _router({EXPLAIN: "local"}, {"local": local})

    router.route(EXPLAIN, SYSTEM, USER)

    assert local.task_classes == [EXPLAIN]


def test_vision_provider_runs_under_the_routed_task_class() -> None:
    cloud = _VisionSpy("cloud", script=["a cat"])
    router = _router({VISION: "cloud"}, {"cloud": cloud})

    router.route_vision(VISION, SYSTEM, USER, cast(Sequence[Any], [("image/png", b"png")]))

    assert cloud.task_classes == [VISION]


def test_answering_target_is_logged_once() -> None:
    logged: list[str] = []
    local = FakeProvider(name="local", script=["reply"])
    router = Router({EXPLAIN: "local"}, {"local": local}, logged.append)

    router.route(EXPLAIN, SYSTEM, USER)

    assert logged == [f"route {EXPLAIN}: answered by local"]


def test_target_missing_from_providers_is_route_exhausted_not_configured() -> None:
    router = _router({EXPLAIN: "cloud"}, {"local": FakeProvider(name="local")})

    with pytest.raises(RouteExhausted) as excinfo:
        router.route(EXPLAIN, SYSTEM, USER)

    assert [(a.provider, a.outcome) for a in excinfo.value.attempts] == [
        ("cloud", "not_configured")
    ]


def test_unknown_task_class_raises_routing_error() -> None:
    router = _router({EXPLAIN: "local"}, {"local": FakeProvider(name="local")})

    with pytest.raises(RoutingError, match="unknown task class"):
        router.route("nope", SYSTEM, USER)


def test_build_router_reads_one_target_per_task_class_from_the_example_config() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})

    router = build_router(cfg, cast(CoreClient, _RelayAbsent()))

    assert isinstance(router, Router)


def test_build_router_task_class_without_chain_raises() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    chains = {
        name: value for name, value in cfg.sections["model_chains"].items() if name != EXPLAIN
    }
    sections = {**cfg.sections, "model_chains": chains}

    with pytest.raises(RoutingError, match="task class explain has no model chain"):
        build_router(Config(sections=sections), cast(CoreClient, _RelayAbsent()))


def test_build_router_chain_with_unknown_tier_raises() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    chains = {**cfg.sections["model_chains"], EXPLAIN: ["kata-x"]}
    sections = {**cfg.sections, "model_chains": chains}

    with pytest.raises(RoutingError, match="names unknown tier 'kata-x'"):
        build_router(Config(sections=sections), cast(CoreClient, _RelayAbsent()))


def test_route_vision_on_a_text_only_target_is_refused() -> None:
    local = FakeProvider(name="local", script=["never"], vision=False)
    router = _router({VISION: "local"}, {"local": local})

    with pytest.raises(RouteExhausted) as excinfo:
        router.route_vision(VISION, SYSTEM, USER, cast(Sequence[Any], [("image/png", b"png")]))

    assert excinfo.value.no_vision is True
    assert local.vision_calls == []


class _CountedSpy:
    """A provider that returns a counted completion and records the temperature each call carries."""

    name = "local"
    is_cloud = False

    def __init__(self, completion: Completion) -> None:
        self._completion = completion
        self.temperatures: list[float | None] = []

    def complete(self, system: str, user: str, temperature: float | None = None) -> str:
        raise AssertionError("the router calls complete_counted for a counted provider")

    def complete_counted(
        self, system: str, user: str, temperature: float | None = None
    ) -> Completion:
        self.temperatures.append(temperature)
        return self._completion


def test_routed_carries_the_reported_usage() -> None:
    usage = TokenUsage(input_tokens=3, output_tokens=4, model="model-a")
    local = _CountedSpy(Completion(text="reply", usage=usage))
    router = _router({EXPLAIN: "local"}, {"local": local})

    routed = router.route(EXPLAIN, SYSTEM, USER)

    assert routed.reply == "reply"
    assert routed.usage == usage


def test_plain_provider_gives_no_usage() -> None:
    local = _TemperatureSpy("local", script=["reply"])
    router = _router({EXPLAIN: "local"}, {"local": local})

    routed = router.route(EXPLAIN, SYSTEM, USER)

    assert routed.reply == "reply"
    assert routed.usage is None


def test_counted_call_sends_the_same_temperature() -> None:
    local = _CountedSpy(Completion(text="reply", usage=None))
    router = Router({EXPLAIN: "local"}, {"local": local}, [].append, temperatures={EXPLAIN: 0.2})

    router.route(EXPLAIN, SYSTEM, USER)

    assert local.temperatures == [0.2]
