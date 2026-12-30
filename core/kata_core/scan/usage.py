"""Token usage of a scan job: the worker posts one row per model; the hooks keep only well-formed rows.

A row is `{model, calls, input_tokens, output_tokens}`: `model` a str, the three counts ints that are
not bool and not negative. A list with any other row, or a value that is not a list, is malformed.
"""

from __future__ import annotations

from typing import Any

USAGE_KEY = "usage"
_COUNT_KEYS = ("calls", "input_tokens", "output_tokens")


def well_formed_usage(value: Any) -> list[dict[str, Any]] | None:
    """The usage rows of a job output, or None when the output has none or a malformed one."""
    if not isinstance(value, list):
        return None
    rows: list[dict[str, Any]] = []
    for row in value:
        if not _is_row(row):
            return None
        rows.append({"model": row["model"], **{key: row[key] for key in _COUNT_KEYS}})
    return rows


def _is_row(row: Any) -> bool:
    """True when `row` is a dict with a str model and three non-negative int counts."""
    if not isinstance(row, dict) or not isinstance(row.get("model"), str):
        return False
    return all(_is_count(row.get(key)) for key in _COUNT_KEYS)


def _is_count(value: Any) -> bool:
    """True for an int that is not a bool and not negative."""
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0
