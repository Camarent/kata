"""Cloud usage per cloud tier, and the one warning when a user's day crosses a tier's soft limit.

A usage row belongs to a cloud tier when the tier model equals the row's model or is a prefix of it.
Tokens are input plus output tokens; cache tokens are not counted. Nothing here blocks a call.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any

import psycopg

from kata_core.config import Config, ConfigError
from kata_core.model_routing import CLOUD_ENGINE, Routing, Tier, load_routing
from kata_core.storage.usage import get_addon_usage

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class TierUsage:
    """Calls and token counts of one cloud tier over one day."""

    calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0

    @property
    def tokens(self) -> int:
        return self.input_tokens + self.output_tokens


def cloud_tiers(routing: Routing) -> list[Tier]:
    """The cloud tiers of `routing`, by name."""
    return sorted(
        (tier for tier in routing.tiers.values() if tier.engine == CLOUD_ENGINE),
        key=lambda tier: tier.name,
    )


def tier_for_model(tiers: Iterable[Tier], model: str) -> Tier | None:
    """The cloud tier whose model equals `model` or is a prefix of it. The longest such model wins."""
    matches = [
        tier for tier in tiers if tier.engine == CLOUD_ENGINE and model.startswith(tier.model)
    ]
    return max(matches, key=lambda tier: len(tier.model), default=None)


def sum_by_tier(
    tiers: Sequence[Tier], rows: Iterable[tuple[str, int, int, int]]
) -> dict[str, TierUsage]:
    """Sum (model, input_tokens, output_tokens, calls) rows into one TierUsage per tier name.

    Rows whose model belongs to no tier of `tiers` are left out.
    """
    sums = {tier.name: TierUsage() for tier in tiers}
    for model, input_tokens, output_tokens, calls in rows:
        tier = tier_for_model(tiers, model)
        if tier is None:
            continue
        current = sums[tier.name]
        sums[tier.name] = TierUsage(
            calls=current.calls + calls,
            input_tokens=current.input_tokens + input_tokens,
            output_tokens=current.output_tokens + output_tokens,
        )
    return sums


def over_soft_limit(tier: Tier, usage: TierUsage) -> bool:
    """True when the token or call count is at or above the tier's non-zero soft limit."""
    tokens_over = tier.soft_limit_tokens > 0 and usage.tokens >= tier.soft_limit_tokens
    calls_over = tier.soft_limit_calls > 0 and usage.calls >= tier.soft_limit_calls
    return tokens_over or calls_over


def warn_on_soft_limit_crossing(
    conn: psycopg.Connection[Any],
    cfg: Config,
    user_id: int,
    day: date,
    model: str,
    input_tokens: int,
    output_tokens: int,
) -> None:
    """Log one warning when this call takes the user's day over a soft limit of its cloud tier.

    Call it after the usage write of the call. It never raises: a routing that does not load (a
    ConfigError, RoutingError included) is reported where the chains load, and a failed read skips
    the check, so the relay post is not blocked. The read runs in a savepoint, so a failed read
    leaves the caller's transaction usable.
    """
    try:
        tiers = cloud_tiers(load_routing(cfg))
    except ConfigError:
        return
    tier = tier_for_model(tiers, model)
    if tier is None or (tier.soft_limit_tokens == 0 and tier.soft_limit_calls == 0):
        return
    try:
        with conn.transaction():
            rows = get_addon_usage(conn, user_id, day)
    except psycopg.Error:
        logger.warning("cloud soft limit check skipped: the day's usage could not be read")
        return
    after = sum_by_tier(tiers, [(row[0], row[1], row[2], row[5]) for row in rows])[tier.name]
    before = TierUsage(
        calls=after.calls - 1,
        input_tokens=after.input_tokens - input_tokens,
        output_tokens=after.output_tokens - output_tokens,
    )
    if over_soft_limit(tier, after) and not over_soft_limit(tier, before):
        logger.warning("cloud tier %s crossed its soft limit today (UTC)", tier.name)
