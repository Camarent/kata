"""Pure status mapping of dojo counts to a kata status (learn platform)."""

from __future__ import annotations

import pytest
from kata_core.learn.status_map import KNOWN, LEARNING, NEW, map_group


@pytest.mark.parametrize(
    ("total", "unseen", "mature", "expected"),
    [
        (0, 0, 0, NEW),  # empty group
        (4, 4, 0, NEW),  # all unseen
        (4, 0, 4, KNOWN),  # all mature
        (4, 2, 1, LEARNING),  # mixed
        (4, 2, 2, LEARNING),  # mature + unseen mix
        (4, 0, 0, LEARNING),  # neither unseen nor mature: learning
    ],
)
def test_map_group(total: int, unseen: int, mature: int, expected: str) -> None:
    assert map_group(total, unseen, mature) == expected
