"""set_viewport against a fake window: waits for a slow viewport, corrects a framed window, gives up within the bound,
and does not report success from a viewport that is stale. No browser needed, so the non-browser gate runs these."""

from __future__ import annotations

import time
from typing import Any

import pytest

from tests.browser import shots
from tests.browser.shots import set_viewport


class SettlingViewportDriver:
    """Fake window: after a resize the viewport keeps its old size for SETTLE_READS - 1 reads.

    The settled viewport is the outer size less frame (the window's own borders and bars). When stuck_at
    is set, the viewport always reports stuck_at, whatever the window is resized to.
    """

    SETTLE_READS = 3

    def __init__(
        self, stuck_at: tuple[int, int] | None = None, frame: tuple[int, int] = (0, 0)
    ) -> None:
        self.stuck_at = stuck_at
        self.frame = frame
        self.outer = (1024, 700)
        self.old_viewport = self._settled()
        self.reads_since_resize = self.SETTLE_READS
        self.resizes: list[tuple[int, int]] = []

    def _settled(self) -> tuple[int, int]:
        return self.outer[0] - self.frame[0], self.outer[1] - self.frame[1]

    def set_window_size(self, width: int, height: int) -> None:
        self.old_viewport = self._settled()
        self.outer = (width, height)
        self.reads_since_resize = 0
        self.resizes.append((width, height))

    def get_window_size(self) -> dict[str, int]:
        return {"width": self.outer[0], "height": self.outer[1]}

    def execute_script(self, script: str) -> list[int]:
        self.reads_since_resize += 1
        if self.stuck_at is not None:
            return list(self.stuck_at)
        if self.reads_since_resize < self.SETTLE_READS:
            return list(self.old_viewport)
        return list(self._settled())


def test_set_viewport_waits_for_a_slow_viewport_instead_of_correcting_it() -> None:
    driver = SettlingViewportDriver()
    set_viewport(driver, 390, 844)
    assert driver.resizes == [(390, 844)]


def test_set_viewport_corrects_a_framed_window_without_sitting_out_the_wait(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(shots, "VIEWPORT_WAIT_SECONDS", 10.0)
    driver = SettlingViewportDriver(frame=(0, 85))
    started = time.monotonic()
    set_viewport(driver, 390, 844)
    assert driver.resizes == [(390, 844), (390, 929)]
    assert time.monotonic() - started < 8.0


def test_set_viewport_raises_within_the_wait_bound_when_the_size_never_matches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(shots, "VIEWPORT_WAIT_SECONDS", 0.1)
    driver = SettlingViewportDriver(stuck_at=(380, 834))
    with pytest.raises(AssertionError, match="viewport is 380x834, requested 390x844"):
        set_viewport(driver, 390, 844)


def test_set_viewport_to_the_same_size_again_waits_for_the_resize_to_take_effect() -> None:
    # The second call finds the viewport already at the target; it must not report success from that stale
    # size while the window is being resized under a frame.
    driver: Any = SettlingViewportDriver(frame=(0, 85))
    set_viewport(driver, 390, 844)
    set_viewport(driver, 390, 844)
    assert driver.execute_script("return [window.innerWidth, window.innerHeight];") == [390, 844]
