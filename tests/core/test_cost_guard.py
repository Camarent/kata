"""Soft-limit warning of a cloud tier: logged once at the crossing, per user, never with zero limits."""

from __future__ import annotations

import logging
from datetime import date
from typing import Any

import psycopg
from kata_core.config import Config
from kata_core.relay.cost_guard import warn_on_soft_limit_crossing
from kata_core.storage.usage import add_addon_usage
from support.scratch_db import ScratchDatabase

DAY = date(2026, 1, 1)
CLOUD_MODEL = "claude-haiku-5-5"
# A dated model id: the tier model is a prefix of it, so the row belongs to the "low" tier.
DATED_MODEL = "claude-haiku-5-5-20260101"
LOGGER = "kata_core.relay.cost_guard"


def _cfg(soft_limit_tokens: int, soft_limit_calls: int) -> Config:
    """Routing sections of one local tier and one cloud tier, the cloud tier carrying the limits."""
    local = {
        "engine": "local",
        "model": "",
        "deadline_seconds": 45,
        "soft_limit_tokens": 0,
        "soft_limit_calls": 0,
    }
    cloud = {
        "engine": "cloud",
        "model": CLOUD_MODEL,
        "deadline_seconds": 60,
        "soft_limit_tokens": soft_limit_tokens,
        "soft_limit_calls": soft_limit_calls,
    }
    return Config(
        sections={
            "models": {"local_enabled": False, "cloud_retry_backoff_seconds": 2},
            "model_tiers": {"kata-l": local, "low": cloud},
            "model_chains": {"tag": ["kata-l", "low"]},
        }
    )


def _overlap_cfg() -> Config:
    """Two cloud tiers whose models overlap: "low-dated" (the dated id) is a longer prefix match of "low".

    Only "low" carries a call soft limit, of 2.
    """
    local = {
        "engine": "local",
        "model": "",
        "deadline_seconds": 45,
        "soft_limit_tokens": 0,
        "soft_limit_calls": 0,
    }
    low = {
        "engine": "cloud",
        "model": CLOUD_MODEL,
        "deadline_seconds": 60,
        "soft_limit_tokens": 0,
        "soft_limit_calls": 2,
    }
    low_dated = {
        "engine": "cloud",
        "model": DATED_MODEL,
        "deadline_seconds": 60,
        "soft_limit_tokens": 0,
        "soft_limit_calls": 0,
    }
    return Config(
        sections={
            "models": {"local_enabled": False, "cloud_retry_backoff_seconds": 2},
            "model_tiers": {"kata-l": local, "low": low, "low-dated": low_dated},
            "model_chains": {"tag": ["kata-l", "low"], "summary": ["kata-l", "low-dated"]},
        }
    )


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    user_id: int = row[0]
    return user_id


def _spend(
    conn: psycopg.Connection[Any], cfg: Config, user_id: int, model: str = DATED_MODEL
) -> None:
    """One call of 3 input and 5 output tokens, written and then checked, as the relay post does."""
    add_addon_usage(conn, user_id, DAY, model, 3, 5)
    warn_on_soft_limit_crossing(conn, cfg, user_id, DAY, model, 3, 5)


def _warnings(caplog: Any) -> list[logging.LogRecord]:
    return [record for record in caplog.records if record.levelno == logging.WARNING]


def test_warning_is_logged_once_at_the_crossing_and_not_on_the_next_call(
    db: ScratchDatabase, caplog: Any
) -> None:
    cfg = _cfg(soft_limit_tokens=0, soft_limit_calls=2)
    with db.connect() as conn:
        alice = _user(conn, "alice")
        with caplog.at_level(logging.WARNING, logger=LOGGER):
            _spend(conn, cfg, alice)
            assert _warnings(caplog) == []
            _spend(conn, cfg, alice)
            assert len(_warnings(caplog)) == 1
            _spend(conn, cfg, alice)

    assert len(_warnings(caplog)) == 1


def test_one_users_crossing_is_not_another_users_crossing(db: ScratchDatabase, caplog: Any) -> None:
    cfg = _cfg(soft_limit_tokens=0, soft_limit_calls=2)
    with db.connect() as conn:
        alice = _user(conn, "alice")
        bob = _user(conn, "bob")
        with caplog.at_level(logging.WARNING, logger=LOGGER):
            _spend(conn, cfg, alice)
            _spend(conn, cfg, bob)

    assert _warnings(caplog) == []


def test_token_limit_crossing_is_logged_once(db: ScratchDatabase, caplog: Any) -> None:
    cfg = _cfg(soft_limit_tokens=8, soft_limit_calls=0)
    with db.connect() as conn:
        alice = _user(conn, "alice")
        with caplog.at_level(logging.WARNING, logger=LOGGER):
            _spend(conn, cfg, alice)
            _spend(conn, cfg, alice)
            _spend(conn, cfg, alice)

    assert len(_warnings(caplog)) == 1


def test_no_warning_when_both_soft_limits_are_zero(db: ScratchDatabase, caplog: Any) -> None:
    cfg = _cfg(soft_limit_tokens=0, soft_limit_calls=0)
    with db.connect() as conn:
        alice = _user(conn, "alice")
        with caplog.at_level(logging.WARNING, logger=LOGGER):
            for _ in range(3):
                _spend(conn, cfg, alice)

    assert _warnings(caplog) == []


def test_overlapping_tier_calls_do_not_count_toward_the_shorter_tier(
    db: ScratchDatabase, caplog: Any
) -> None:
    """A dated-model call belongs to "low-dated" only; "low" reaches 1 call, under its limit of 2."""
    cfg = _overlap_cfg()
    with db.connect() as conn:
        alice = _user(conn, "alice")
        with caplog.at_level(logging.WARNING, logger=LOGGER):
            _spend(conn, cfg, alice, DATED_MODEL)
            _spend(conn, cfg, alice, CLOUD_MODEL)

    assert _warnings(caplog) == []
