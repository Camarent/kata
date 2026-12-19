"""Per-user allowed quiz sources (table `quiz_allowed_source`, migration 0032).

Each user has one row per host. A row is `trusted` (a quiz may draw from it), `pending` (asked for,
not yet trusted) or `removed` (the owner dropped it). `allowed_tier` answers for trusted rows only.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import psycopg

from kata_core.quiz.allowlist import DEFAULT_SOURCES, Tier, default_tier, url_host

TRUSTED = "trusted"
PENDING = "pending"
REMOVED = "removed"
MAX_PENDING_SOURCES = 100


@dataclass(frozen=True, slots=True)
class AllowedSource:
    """One host a user has allowed, pended or removed."""

    host: str
    tier: Tier
    status: str


def _host_key(host: str) -> str:
    """Return `host` in the form `allowed_tier` looks up: lowercase, as `url_host` gives it."""
    return host.lower()


def _tier_for(host: str) -> Tier:
    """A default host keeps its default tier; any host the owner adds is tier 2."""
    return default_tier(host) or Tier.TWO


def ensure_seeded(conn: psycopg.Connection[Any], user_id: int) -> None:
    """Insert one trusted row per default source host for `user_id`.

    Idempotent. A row that already exists, including a removed one, is left as it is.
    """
    for source in DEFAULT_SOURCES:
        conn.execute(
            "INSERT INTO quiz_allowed_source (user_id, host, tier, status, licence_name, licence_url) "
            "VALUES (%s, %s, %s, %s, %s, %s) "
            "ON CONFLICT (user_id, host) DO NOTHING",
            (
                user_id,
                source.host,
                int(source.tier),
                TRUSTED,
                source.licence_name,
                source.licence_url,
            ),
        )


def request_pending(conn: psycopg.Connection[Any], user_id: int, host: str) -> bool:
    """Ask for `host` as a pending source.

    A trusted row stays trusted; a removed row becomes pending.

    Returns True when a row was written. Returns False when nothing was written: the user has
    MAX_PENDING_SOURCES pending rows and `host` has no row yet, or `host` is trusted already.
    A transaction-scoped advisory lock on `user_id` runs first, so concurrent calls for one user
    queue behind each other and cannot pass the cap; the lock ends with the caller's commit.
    An existing row is still updated at the cap.
    """
    host = _host_key(host)
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (user_id,))
    cursor = conn.execute(
        "INSERT INTO quiz_allowed_source (user_id, host, tier, status) "
        "SELECT %s, %s, %s, %s "
        "WHERE (SELECT count(*) FROM quiz_allowed_source WHERE user_id = %s AND status = %s) < %s "
        "OR EXISTS (SELECT 1 FROM quiz_allowed_source WHERE user_id = %s AND host = %s) "
        "ON CONFLICT (user_id, host) DO UPDATE SET status = EXCLUDED.status "
        "WHERE quiz_allowed_source.status IN (%s, %s)",
        (
            user_id,
            host,
            int(_tier_for(host)),
            PENDING,
            user_id,
            PENDING,
            MAX_PENDING_SOURCES,
            user_id,
            host,
            REMOVED,
            PENDING,
        ),
    )
    return cursor.rowcount == 1


def list_source_rows(
    conn: psycopg.Connection[Any], user_id: int
) -> list[tuple[int, AllowedSource]]:
    """Return `(row id, source)` for every row of `user_id`, ordered by host. The routes address rows by id."""
    rows = conn.execute(
        "SELECT id, host, tier, status FROM quiz_allowed_source WHERE user_id = %s ORDER BY host",
        (user_id,),
    ).fetchall()
    return [
        (int(row[0]), AllowedSource(host=str(row[1]), tier=Tier(int(row[2])), status=str(row[3])))
        for row in rows
    ]


def set_source_status(
    conn: psycopg.Connection[Any], user_id: int, source_id: int, status: str
) -> bool:
    """Set the status of row `source_id` when it belongs to `user_id`. False when no such row of the user."""
    cursor = conn.execute(
        "UPDATE quiz_allowed_source SET status = %s WHERE id = %s AND user_id = %s",
        (status, source_id, user_id),
    )
    return cursor.rowcount == 1


def allowed_tier(conn: psycopg.Connection[Any], user_id: int, url: str) -> Tier | None:
    """Return the tier of `url` for `user_id`, or None.

    None unless `url` is https on port 443 with no userinfo, and its exact host is a trusted row.
    """
    host = url_host(url)
    if host is None:
        return None
    row = conn.execute(
        "SELECT tier FROM quiz_allowed_source WHERE user_id = %s AND host = %s AND status = %s",
        (user_id, host, TRUSTED),
    ).fetchone()
    if row is None:
        return None
    return Tier(int(row[0]))


def row_licence(
    conn: psycopg.Connection[Any], user_id: int, host: str
) -> tuple[str | None, str | None]:
    """Return `(licence_name, licence_url)` stored on `user_id`'s row for `host`.

    Both are None when the row does not exist or was added without a licence.
    """
    row = conn.execute(
        "SELECT licence_name, licence_url FROM quiz_allowed_source WHERE user_id = %s AND host = %s",
        (user_id, _host_key(host)),
    ).fetchone()
    if row is None:
        return None, None
    return row[0], row[1]


def row_status(conn: psycopg.Connection[Any], user_id: int, host: str) -> str | None:
    """Return the status of `user_id`'s row for `host`, or None when the row does not exist."""
    row = conn.execute(
        "SELECT status FROM quiz_allowed_source WHERE user_id = %s AND host = %s",
        (user_id, _host_key(host)),
    ).fetchone()
    if row is None:
        return None
    return str(row[0])
