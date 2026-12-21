"""tag_fields reads the decoded model tag reply; it fails loudly on bad shapes."""

from __future__ import annotations

import json

import pytest
from kata_worker.model import ModelError, strip_fence, tag_fields

GOOD_REPLY = '{"category": "Networking", "topic": "TCP handshake"}'


def test_good_reply_returns_category_and_topic() -> None:
    assert tag_fields(json.loads(GOOD_REPLY)) == ("Networking", "TCP handshake")


def test_fenced_reply_is_unwrapped() -> None:
    assert tag_fields(json.loads(strip_fence(f"```json\n{GOOD_REPLY}\n```"))) == (
        "Networking",
        "TCP handshake",
    )


@pytest.mark.parametrize(
    "fields",
    [
        ["Networking", "TCP handshake"],
        {"category": "", "topic": "TCP handshake"},
        {"category": "Networking"},
    ],
)
def test_bad_reply_raises_model_error(fields: object) -> None:
    with pytest.raises(ModelError):
        tag_fields(fields)
