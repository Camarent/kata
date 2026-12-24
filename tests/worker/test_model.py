"""tag_fields reads the TAG line of the model reply; it fails loudly when no well-formed line is there."""

from __future__ import annotations

import pytest
from kata_worker.model import ModelError, strip_fence, tag_fields

GOOD_LINE = "TAG: Networking | TCP handshake"


def test_good_line_returns_category_and_topic() -> None:
    assert tag_fields(GOOD_LINE) == ("Networking", "TCP handshake")


def test_line_without_spaces_around_the_pipe_is_read() -> None:
    assert tag_fields("TAG: Networking|TCP handshake") == ("Networking", "TCP handshake")


def test_fenced_line_is_read() -> None:
    assert tag_fields(strip_fence(f"```\n{GOOD_LINE}\n```")) == ("Networking", "TCP handshake")


@pytest.mark.parametrize(
    "reply",
    [
        "",
        "Networking | TCP handshake",
        "TAG: Networking",
        "TAG: | TCP handshake",
        '{"category": "Networking", "topic": "TCP handshake"}',
    ],
    ids=["blank", "no_tag_word", "no_topic", "empty_category", "json_object"],
)
def test_reply_without_a_well_formed_tag_line_raises_model_error(reply: str) -> None:
    with pytest.raises(ModelError):
        tag_fields(reply)


def test_first_well_formed_tag_line_wins() -> None:
    reply = f"TAG: broken\n{GOOD_LINE}\nTAG: Other | Second"

    assert tag_fields(reply) == ("Networking", "TCP handshake")
