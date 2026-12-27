"""Page text sizes as the relay counts them, and cuts that keep each part within a byte budget.

The relay counts the JSON-encoded UTF-8 bytes of a text (`json_bytes`). A cut prefers a blank line,
then a line end, then a space, and falls inside a word only when none of those fits the budget.
A cut never splits a secret match the egress scanner finds in the whole text: the cut moves back
to a line end before the match, so one part holds the whole match.
"""

from __future__ import annotations

import json
from collections.abc import Callable

from kata_core.egress.scanner import scan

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


def _finding_offsets(text: str) -> list[int]:
    """Start offsets of the secret findings the scanner reports in the whole `text`."""
    return [finding.offset for finding in scan(text)]


def _safe_cut(rest: str, budget: int, offsets: list[int]) -> int:
    """`cut_index` of `rest`, moved back so that no secret match is split.

    `offsets` are the whole-text finding offsets relative to `rest`. A finding before the cut that the
    part's own scan does not report at its offset is split: the cut moves to the last line end before
    it, or to its offset when no line end lies before it. Returns 0 when the budget holds no part.
    """
    cut = cut_index(rest, budget)
    while cut:
        reported = {finding.offset for finding in scan(rest[:cut])}
        split = [offset for offset in offsets if offset < cut and offset not in reported]
        if not split:
            return cut
        start = min(split)
        cut = (rest.rfind(LINE_END, 0, start) + 1) or start
    return cut


def cut_text(text: str, budget: int) -> str:
    """The first part of `text` that `split_text` would send, or "" when not even one character fits."""
    return text[: _safe_cut(text, budget, _finding_offsets(text))]


def split_text(text: str, budget: int) -> list[str]:
    """Parts of `text`, each within `budget` json bytes, that join back to `text`.

    No secret match the scanner finds in `text` is split across two parts.
    Raise ValueError when `budget` holds no character of the text, or no whole secret match.
    """
    offsets = _finding_offsets(text)
    parts: list[str] = []
    start = 0
    while json_bytes(text[start:]) > budget:
        rest = text[start:]
        cut = _safe_cut(rest, budget, [offset - start for offset in offsets if offset >= start])
        if cut == 0:
            raise ValueError(
                f"budget of {budget} json bytes holds no character of the text, or no whole secret match"
            )
        parts.append(rest[:cut])
        start += cut
    parts.append(text[start:])
    return parts
