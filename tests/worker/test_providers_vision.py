"""Vision provider calls: the text-only refusal."""

from __future__ import annotations

import pytest
from kata_worker.providers.base import ProviderError, require_vision


def test_text_only_provider_is_refused_by_require_vision() -> None:
    class TextOnly:
        name = "text"
        is_cloud = False

        def complete(self, system: str, user: str) -> str:
            return ""

    with pytest.raises(ProviderError, match="does not take images"):
        require_vision(TextOnly())
