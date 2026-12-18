"""The scan.graph class routes local first with the mid cloud engine as its second tier."""

from __future__ import annotations

from typing import cast

import pytest
from fakes.fake_provider import FakeProvider
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_core.model_routing import load_routing, resolve_chain
from kata_worker.core_client import CoreClient
from kata_worker.handlers import scan_graph as graph_handler
from kata_worker.handlers.scan_extract import SCAN_CLASS
from kata_worker.providers.base import ProviderError
from kata_worker.providers.router import Routed, RouteExhausted, Router, build_router

SYSTEM = "You are a tutor."
USER = "Map this page."
LOCAL_REPLY = "local reply"
CLOUD_REPLY = "cloud reply"


class _RelayAbsent:
    """Stands in for the relay: build_router only passes it to the client providers, never calls it."""


def _config_with_local_enabled(local_enabled: bool) -> Config:
    cfg = load_config(EXAMPLE_PATH, env={})
    models = {**cfg.sections["models"], "local_enabled": local_enabled}
    return Config(sections={**cfg.sections, "models": models})


def _build(cfg: Config) -> Router:
    return build_router(cfg, cast(CoreClient, _RelayAbsent()))


def test_scan_graph_handler_class_is_the_scan_extract_class() -> None:
    assert graph_handler.SCAN_CLASS == SCAN_CLASS == "scan_extract"


def test_local_enabled_first_engine_is_local_and_second_is_mid_cloud() -> None:
    cfg = _config_with_local_enabled(True)
    chain = resolve_chain(load_routing(cfg), SCAN_CLASS)

    assert [tier.name for tier in chain] == ["kata-m", "mid"]
    assert [tier.engine for tier in chain] == ["local", "cloud"]
    assert _build(cfg).target_of(SCAN_CLASS) == "local"


def test_local_disabled_routes_scan_graph_to_cloud_and_never_calls_local() -> None:
    target = _build(_config_with_local_enabled(False)).target_of(SCAN_CLASS)
    local = FakeProvider(name="local", script=[LOCAL_REPLY])
    cloud = FakeProvider(name="cloud", is_cloud=True, script=[CLOUD_REPLY])
    router = Router({SCAN_CLASS: target}, {"local": local, "cloud": cloud}, [].append)

    routed = router.route(SCAN_CLASS, SYSTEM, USER)

    assert target == "cloud"
    assert local.calls == []
    assert routed == Routed(reply=CLOUD_REPLY, engine="cloud")


def test_local_failure_falls_back_to_the_cloud_fake_and_names_the_cloud_engine() -> None:
    target = _build(_config_with_local_enabled(True)).target_of(SCAN_CLASS)
    local = FakeProvider(name="local", script=[ProviderError("local down")])
    cloud = FakeProvider(name="cloud", is_cloud=True, script=[CLOUD_REPLY])
    router = Router({SCAN_CLASS: target}, {"local": local, "cloud": cloud}, [].append)

    with pytest.raises(RouteExhausted):
        router.route(SCAN_CLASS, SYSTEM, USER)
    routed = router.route(SCAN_CLASS, SYSTEM, USER, skip_local=True)

    assert target == "local"
    assert local.calls == [(SYSTEM, USER)]
    assert cloud.calls == [(SYSTEM, USER)]
    assert routed == Routed(reply=CLOUD_REPLY, engine="cloud")
