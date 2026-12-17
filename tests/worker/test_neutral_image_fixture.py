"""The neutral request with one image is pinned to a fixture the add-on parses (relay image wire)."""

from __future__ import annotations

from pathlib import Path

from kata_core.relay.contract import NeutralImage
from kata_worker.providers.client import neutral_request

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "neutral-request-image.json"


def test_neutral_request_with_one_image_matches_fixture() -> None:
    image = NeutralImage(media_type="image/png", data="a2F0YS1pbWFnZS1ieXRlcw==")
    text = neutral_request(
        target="local",
        system="Describe the image.",
        user="What is shown?",
        temperature=None,
        max_tokens=256,
        images=[image],
    )
    assert text == FIXTURE.read_text(encoding="utf-8")
