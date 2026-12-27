"""Page text sizes as the relay counts them, and cuts that keep each part within a byte budget.

The relay counts the JSON-encoded UTF-8 bytes of a text (`json_bytes`). A cut prefers a blank line,
then a line end, then a space, and falls inside a word only when none of those fits the budget.
"""

from __future__ import annotations

import json
from collections.abc import Callable

BLANK_LINE = "\n\n"
LINE_END = "\n"
SPACE = " "


def json_bytes(text: str) -> int:
    """UTF-8 bytes of `text` as a JSON string, quotes included. Cyrillic counts two bytes per letter."""
    return len(json.dumps(text, ensure_ascii=False).encode("utf-8"))


def largest_fit(high: int, fits: Callable[[int], bool]) -> int:
    """The largest n in 0..high for which `fits` holds, or 0 when none does.

    `fits` must hold for a run of values from 0 up to its largest answer.
    """
    low = 0
    while low < high:
        middle = (low + high + 1) // 2
        if fits(middle):
            low = middle
        else:
            high = middle - 1
    return low


def cut_index(text: str, budget: int) -> int:
    """Length of the next part of `text`: the longest prefix within `budget` json bytes, cut back to a boundary.

    The cut ends after the last blank line, else after the last line end, else after the last space
    that lies inside that prefix. Returns 0 when not even one character fits.
    """
    if json_bytes(text) <= budget:
        return len(text)
    limit = largest_fit(len(text), lambda length: json_bytes(text[:length]) <= budget)
    for separator in (BLANK_LINE, LINE_END, SPACE):
        at = text.rfind(separator, 0, limit)
        if at >= 0:
            return at + len(separator)
    return limit


def cut_text(text: str, budget: int) -> str:
    """The first part of `text` that `split_text` would send, or "" when not even one character fits."""
    return text[: cut_index(text, budget)]


def split_text(text: str, budget: int) -> list[str]:
    """Parts of `text`, each within `budget` json bytes, that join back to `text`.

    Raise ValueError when `budget` holds no character of the text.
    """
    parts: list[str] = []
    rest = text
    while json_bytes(rest) > budget:
        cut = cut_index(rest, budget)
        if cut == 0:
            raise ValueError(f"budget of {budget} json bytes holds no character of the text")
        parts.append(rest[:cut])
        rest = rest[cut:]
    parts.append(rest)
    return parts
