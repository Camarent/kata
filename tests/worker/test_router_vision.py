"""Router.route_vision: the vision task class answers from its target; a text-only target is refused."""

from __future__ import annotations

from collections.abc import Sequence

import pytest
from fakes.fake_provider import FakeProvider
from kata_worker.providers.base import Completion, ImageInput, Provider, ProviderError
from kata_worker.providers.router import Routed, RouteExhausted, Router, RoutingError

SYSTEM = "You are a tutor."
USER = "What is in this picture?"
IMAGE = ("image/png", b"\x89PNG-data")
VISION = "vision"


class TextOnly:
    """A provider with no complete_vision: it must be refused for images, never called.

    Carries a model_name on purpose: the worker sends no model name, so skipped_models must
    name the target, not the model.
    """

    name = "local"
    is_cloud = False
    model_name = "text-only-model"

    def __init__(self) -> None:
        self.calls = 0

    def complete(self, system: str, user: str) -> str:
        self.calls += 1
        return "text only"


class BrokenVision(FakeProvider):
    """A vision provider whose call always fails with a ProviderError."""

    def complete_vision(self, system: str, user: str, images: Sequence[ImageInput]) -> Completion:
        raise ProviderError("vision backend down")


def _router(target: str, providers: dict[str, Provider], log: list[str]) -> Router:
    return Router({VISION: target}, providers, log.append)


def test_vision_target_answers_with_the_images() -> None:
    cloud = FakeProvider(name="cloud", is_cloud=True, script=["a cat"], vision=True)
    log: list[str] = []

    routed = _router("cloud", {"cloud": cloud}, log).route_vision(VISION, SYSTEM, USER, [IMAGE])

    assert routed == Routed(reply="a cat", engine="cloud")
    assert cloud.vision_calls == [(SYSTEM, USER, (IMAGE,))]
    assert log == ["route vision: answered by cloud"]


def test_text_only_target_is_refused_without_a_call() -> None:
    text_only = TextOnly()
    log: list[str] = []

    with pytest.raises(RouteExhausted, match="local=no_vision") as excinfo:
        _router("local", {"local": text_only}, log).route_vision(VISION, SYSTEM, USER, [IMAGE])

    assert excinfo.value.no_vision is True
    assert excinfo.value.skipped_models == ("local",)
    assert text_only.calls == 0


def test_failing_vision_target_becomes_route_exhausted_with_its_code() -> None:
    broken = BrokenVision(name="cloud", script=["never used"], vision=True)
    log: list[str] = []

    with pytest.raises(RouteExhausted, match="cloud=ProviderError") as excinfo:
        _router("cloud", {"cloud": broken}, log).route_vision(VISION, SYSTEM, USER, [IMAGE])

    assert excinfo.value.code == "provider_unavailable"
    assert excinfo.value.no_vision is False
    assert len(excinfo.value.attempts) == 1


def test_unknown_task_class_raises_routing_error() -> None:
    with pytest.raises(RoutingError, match="unknown task class"):
        _router("cloud", {"cloud": FakeProvider(name="cloud")}, []).route_vision(
            "nope", SYSTEM, USER, [IMAGE]
        )
