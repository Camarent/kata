"""Vision provider calls: the text-only refusal and the secret guard before the inner call."""

from __future__ import annotations

import pytest
from fakes.fake_provider import FakeProvider
from kata_worker.providers.base import ProviderError, require_vision
from kata_worker.providers.guard import SecretBlocked, guarded

SYSTEM = "You are a tutor."
USER = "What is in this picture?"
IMAGE_A = ("image/png", b"\x89PNG-first")
AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP"


def test_text_only_provider_is_refused_by_require_vision() -> None:
    class TextOnly:
        name = "text"
        is_cloud = False

        def complete(self, system: str, user: str) -> str:
            return ""

    with pytest.raises(ProviderError, match="does not take images"):
        require_vision(TextOnly())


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
