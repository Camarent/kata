"""Vision provider calls: image input on the wire, the secret guard, the cost cap and the schedule gate."""

from __future__ import annotations

import base64
import json

import httpx
import pytest
from fakes.fake_provider import FakeProvider
from kata_core.config import EXAMPLE_PATH, load_config
from kata_worker.modelhost.capabilities import CapabilitiesCache, parse
from kata_worker.providers.base import (
    Completion,
    ProviderError,
    VisionProvider,
    require_vision,
)
from kata_worker.providers.guard import SecretBlocked, guarded
from kata_worker.providers.local import LocalProvider
from kata_worker.providers.scheduled import ScheduledLocalProvider

SYSTEM = "You are a tutor."
USER = "What is in this picture?"
IMAGE_A = ("image/png", b"\x89PNG-first")
IMAGE_B = ("image/jpeg", b"\xff\xd8-second")
COST_MODEL = "claude-haiku-5-5"
AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP"


def _gate(fits_alone: bool) -> tuple[ScheduledLocalProvider, FakeProvider]:
    """A schedule gate over a fake local model whose capabilities say `fits_alone`."""
    body = {"schema": 2, "models": {COST_MODEL: {"fits_alone": fits_alone}}, "fits_together": [], "loaded_now": []}
    document = parse(body)
    local = FakeProvider(name="local", script=["local says"])
    cache = CapabilitiesCache(lambda: document, 300.0)
    return ScheduledLocalProvider(local, COST_MODEL, cache, lambda line: None, lambda: 0.0), local


def test_local_provider_matches_the_vision_protocol() -> None:
    assert isinstance(LocalProvider(load_config(EXAMPLE_PATH, env={})), VisionProvider)


def test_text_only_provider_is_refused_by_require_vision() -> None:
    class TextOnly:
        name = "text"
        is_cloud = False

        def complete(self, system: str, user: str) -> str:
            return ""

    with pytest.raises(ProviderError, match="does not take images"):
        require_vision(TextOnly())


def test_local_vision_request_puts_base64_images_in_the_user_message() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"choices": [{"message": {"content": "a dog"}}]})

    provider = LocalProvider(load_config(EXAMPLE_PATH, env={}), transport=httpx.MockTransport(handler))
    completion = provider.complete_vision(SYSTEM, USER, [IMAGE_A, IMAGE_B])

    assert completion == Completion(text="a dog", usage=None)
    messages = json.loads(seen[0].content)["messages"]
    assert messages[0] == {"role": "system", "content": SYSTEM}
    assert messages[1]["role"] == "user"
    assert messages[1]["content"] == USER
    assert messages[1]["images"] == [
        base64.b64encode(IMAGE_A[1]).decode("ascii"),
        base64.b64encode(IMAGE_B[1]).decode("ascii"),
    ]


def test_guard_blocks_secret_in_text_before_the_inner_call() -> None:
    inner = FakeProvider(name="anthropic", is_cloud=True, script=["never"])
    audit: list[object] = []
    provider = guarded(inner, audit.append)

    with pytest.raises(SecretBlocked):
        provider.complete_vision(SYSTEM, f"key {AWS_KEY}", [IMAGE_A])

    assert inner.vision_calls == []
    assert audit


def test_guard_passes_clean_text_and_images_through_unscanned() -> None:
    inner = FakeProvider(name="anthropic", is_cloud=True, script=["fine"])
    provider = guarded(inner, lambda event: None)

    assert provider.complete_vision(SYSTEM, USER, [IMAGE_A]).text == "fine"
    assert inner.vision_calls == [(SYSTEM, USER, (IMAGE_A,))]


def test_scheduled_vision_passes_through_when_the_model_may_run() -> None:
    gate, local = _gate(True)

    assert gate.complete_vision(SYSTEM, USER, [IMAGE_A]).text == "local says"
    assert local.vision_calls == [(SYSTEM, USER, (IMAGE_A,))]


def test_scheduled_vision_refused_by_the_gate_never_reaches_the_local_provider() -> None:
    gate, local = _gate(False)

    with pytest.raises(ProviderError):
        gate.complete_vision(SYSTEM, USER, [IMAGE_A])
    assert local.vision_calls == []
