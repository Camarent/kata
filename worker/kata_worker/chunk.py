"""Size helpers for the requests a handler sends through the router.

A request is the system prompt plus the user message; its size is the UTF-8 byte count of both, the
figure `[relay] max_chunk_bytes` caps.
"""

from __future__ import annotations

from collections.abc import Callable


def request_bytes(system: str, user: str) -> int:
    """UTF-8 bytes of one request: the system prompt and the user message together."""
    return len((system + user).encode())


def longest_fit(length: int, fits: Callable[[int], bool]) -> int:
    """The largest n in 0..length for which fits(n) holds.

    fits must hold for every n up to its largest answer (a shorter text never grows the request).
    Raise ValueError when fits(0) is false: the request is over the cap before any text is added.
    """
    if not fits(0):
        raise ValueError("a request is over the relay cap before any text is added")
    low, high = 0, length
    while low < high:
        middle = (low + high + 1) // 2
        if fits(middle):
            low = middle
        else:
            high = middle - 1
    return low
