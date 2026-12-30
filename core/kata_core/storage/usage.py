"""Per-user daily usage: spend in micro-USD and call count. Every query filters by user_id,
except sum_addon_usage_by_model (cloud usage counts for deep health, no user id returned).

Money is integer micro-USD. add_usage is one atomic upsert: no read-then-write.
"""

from __future__ import annotations

from datetime import date
from typing import Any

import psycopg


def add_usage(conn: psycopg.Connection[Any], user_id: int, day: date, micro_usd: int) -> None:
    """Add `micro_usd` and one call to the row of `user_id` on `day`. Raises ValueError when negative."""
    if micro_usd < 0:
        raise ValueError(f"micro_usd must be >= 0, got {micro_usd}")
    conn.execute(
        "INSERT INTO usage_daily (user_id, day, micro_usd, calls) VALUES (%s, %s, %s, 1) "
        "ON CONFLICT (user_id, day) DO UPDATE SET "
        "micro_usd = usage_daily.micro_usd + EXCLUDED.micro_usd, calls = usage_daily.calls + 1",
        (user_id, day, micro_usd),
    )


def add_addon_usage(
    conn: psycopg.Connection[Any],
    user_id: int,
    day: date,
    model: str,
    input_tokens: int,
    output_tokens: int,
    cache_creation_input_tokens: int = 0,
    cache_read_input_tokens: int = 0,
) -> None:
    """Add token counts and one call to the add-on row of `user_id`, `day` and `model`.

    Advisory: never touches usage_daily. Raises ValueError when any count is negative.
    """
    counts = (input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens)
    if any(count < 0 for count in counts):
        raise ValueError(f"token counts must be >= 0, got {counts}")
    conn.execute(
        "INSERT INTO usage_addon_daily (user_id, day, model, input_tokens, output_tokens, "
        "cache_creation_input_tokens, cache_read_input_tokens, calls) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, 1) "
        "ON CONFLICT (user_id, day, model) DO UPDATE SET "
        "input_tokens = usage_addon_daily.input_tokens + EXCLUDED.input_tokens, "
        "output_tokens = usage_addon_daily.output_tokens + EXCLUDED.output_tokens, "
        "cache_creation_input_tokens = usage_addon_daily.cache_creation_input_tokens "
        "+ EXCLUDED.cache_creation_input_tokens, "
        "cache_read_input_tokens = usage_addon_daily.cache_read_input_tokens "
        "+ EXCLUDED.cache_read_input_tokens, "
        "calls = usage_addon_daily.calls + 1",
        (user_id, day, model, *counts),
    )


def get_addon_usage(
    conn: psycopg.Connection[Any], user_id: int, day: date
) -> list[tuple[str, int, int, int, int, int]]:
    """Return (model, input, output, cache_creation, cache_read, calls) rows of `user_id` on `day`, by model."""
    rows = conn.execute(
        "SELECT model, input_tokens, output_tokens, cache_creation_input_tokens, "
        "cache_read_input_tokens, calls FROM usage_addon_daily "
        "WHERE user_id = %s AND day = %s ORDER BY model",
        (user_id, day),
    ).fetchall()
    return [
        (str(row[0]), int(row[1]), int(row[2]), int(row[3]), int(row[4]), int(row[5]))
        for row in rows
    ]


def get_addon_usage_between(
    conn: psycopg.Connection[Any], user_id: int, first_day: date, last_day: date
) -> list[tuple[str, int, int, int, int, int]]:
    """Return (model, input, output, cache_creation, cache_read, calls) sums of `user_id` over
    `first_day` to `last_day`, both included, by model."""
    rows = conn.execute(
        "SELECT model, sum(input_tokens), sum(output_tokens), sum(cache_creation_input_tokens), "
        "sum(cache_read_input_tokens), sum(calls) FROM usage_addon_daily "
        "WHERE user_id = %s AND day BETWEEN %s AND %s GROUP BY model ORDER BY model",
        (user_id, first_day, last_day),
    ).fetchall()
    return [
        (str(row[0]), int(row[1]), int(row[2]), int(row[3]), int(row[4]), int(row[5]))
        for row in rows
    ]


def sum_addon_usage_by_model(
    conn: psycopg.Connection[Any], day: date
) -> list[tuple[str, int, int, int]]:
    """Return (model, input, output, calls) sums over all users on `day`, by model.

    The one exception to the user_id rule: it reads every user's add-on rows and returns no user id.
    Deep health uses it for cloud usage counts only.
    """
    rows = conn.execute(
        "SELECT model, sum(input_tokens), sum(output_tokens), sum(calls) "
        "FROM usage_addon_daily WHERE day = %s GROUP BY model ORDER BY model",
        (day,),
    ).fetchall()
    return [(str(row[0]), int(row[1]), int(row[2]), int(row[3])) for row in rows]


def get_usage(conn: psycopg.Connection[Any], user_id: int, day: date) -> tuple[int, int]:
    """Return (micro_usd, calls) of `user_id` on `day`, or (0, 0) when there is no row."""
    row = conn.execute(
        "SELECT micro_usd, calls FROM usage_daily WHERE user_id = %s AND day = %s",
        (user_id, day),
    ).fetchone()
    if row is None:
        return (0, 0)
    return (int(row[0]), int(row[1]))
