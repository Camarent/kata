"""The config example holds no token value. No network."""

from __future__ import annotations

from kata_core.config import EXAMPLE_PATH

TOKEN = "sk-leak" + "-probe-" + "7f3a9c"  # built from parts: keeps the repo's own secret scanner quiet


def test_example_config_has_no_token_value() -> None:
    text = EXAMPLE_PATH.read_text(encoding="utf-8")
    assert TOKEN not in text
    assert "sk-" not in text
    assert 'api_key_env = "KATA_OPENAI_API_KEY"' in text
