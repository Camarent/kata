"""Circuit breaker: a key that was unreachable is skipped until its cooldown passes."""

from __future__ import annotations

from collections.abc import Callable, Hashable


class CircuitBreaker:
    """Open/closed state per key. `trip` opens a key for `cooldown_seconds` as read by `clock`."""

    def __init__(self, cooldown_seconds: float, clock: Callable[[], float]) -> None:
        self._cooldown_seconds = cooldown_seconds
        self._clock = clock
        self._open_until: dict[Hashable, float] = {}

    def trip(self, key: Hashable) -> None:
        """Open `key` until the cooldown has passed from now."""
        self._open_until[key] = self._clock() + self._cooldown_seconds

    def is_open(self, key: Hashable) -> bool:
        """True while `key` is still inside its cooldown; a key never tripped is closed."""
        until = self._open_until.get(key)
        return until is not None and self._clock() < until
