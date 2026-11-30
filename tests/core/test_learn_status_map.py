"""Pure status mapping of dojo counts to a kata status (learn platform)."""

from __future__ import annotations

import pytest
from kata_core.learn.status_map import KNOWN, LEARNING, NEW, map_group


@pytest.mark.parametrize(
    ("total", "unseen", "learning", "mature", "expected"),
    [
        (0, 0, 0, 0, NEW),  # empty group
        (4, 4, 0, 0, NEW),  # all unseen
        (4, 0, 0, 4, KNOWN),  # all mature
        (4, 2, 1, 1, LEARNING),  # mixed
        (4, 2, 0, 2, LEARNING),  # mature + unseen mix, nothing learning
        (4, 0, 4, 0, LEARNING),  # learning only
    ],
)
def test_map_group(total: int, unseen: int, learning: int, mature: int, expected: str) -> None:
    assert map_group(total, unseen, learning, mature) == expected
