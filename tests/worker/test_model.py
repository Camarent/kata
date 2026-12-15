"""parse_tag reads the model's tag reply; it fails loudly on bad replies."""

from __future__ import annotations

import pytest
from kata_worker.model import ModelError, parse_tag

GOOD_REPLY = '{"category": "Networking", "topic": "TCP handshake"}'


def test_good_reply_returns_category_and_topic() -> None:
    assert parse_tag(GOOD_REPLY) == ("Networking", "TCP handshake")


def test_reply_missing_closing_brace_is_repaired() -> None:
    assert parse_tag(GOOD_REPLY[:-1]) == ("Networking", "TCP handshake")


def test_fenced_reply_is_unwrapped() -> None:
    assert parse_tag(f"```json\n{GOOD_REPLY}\n```") == ("Networking", "TCP handshake")


@pytest.mark.parametrize(
    "reply",
    [
        "not json at all",
        '["Networking", "TCP handshake"]',
        '{"category": "", "topic": "TCP handshake"}',
        '{"category": "Networking"}',
    ],
)
def test_bad_reply_raises_model_error(reply: str) -> None:
    with pytest.raises(ModelError):
        parse_tag(reply)
