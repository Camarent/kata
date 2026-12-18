"""Comparison form of a graph name: the one function the store and the tests both use."""

from __future__ import annotations

import unicodedata

# Symbols that name a thing when they end it: "C#" and "C++" stay apart from "C".
KEEP_AT_EDGE = frozenset("+#")


def _is_edge_char(ch: str) -> bool:
    if ch in KEEP_AT_EDGE:
        return False
    return ch.isspace() or unicodedata.category(ch).startswith("P")


def norm(text: str) -> str:
    """Return the comparison form of `text`.

    The text is casefolded, runs of whitespace become one space, and whitespace and punctuation
    are stripped from both ends (`KEEP_AT_EDGE` excepted). Inner punctuation stays. Returns ""
    when nothing is left, so the caller refuses to match on it.
    """
    folded = " ".join(text.casefold().split())
    start, end = 0, len(folded)
    while start < end and _is_edge_char(folded[start]):
        start += 1
    while end > start and _is_edge_char(folded[end - 1]):
        end -= 1
    return folded[start:end]
