"""Study profile store (L6): one `study_profile` row per user, with values clamped to their ranges.

`target_retention` and `interval_bias` are clamped to the ranges `session` uses (TARGET_RETENTION_RANGE,
INTERVAL_BIAS_RANGE). A user without a row reads the defaults. Writes clamp before they store, so a row
never holds a value outside its range.
"""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.study.session import INTERVAL_BIAS_RANGE, TARGET_RETENTION_RANGE, StudyProfile

DEFAULT_PROFILE = StudyProfile(
    daily_cap=20,
    daily_minutes=5,
    seconds_per_item=20.0,
    interval_bias=1.0,
    target_retention=0.80,
    notify=False,
)


def clamp_profile(profile: StudyProfile) -> StudyProfile:
    """Return `profile` with target_retention and interval_bias moved into their L6 ranges."""
    low_retention, high_retention = TARGET_RETENTION_RANGE
    low_bias, high_bias = INTERVAL_BIAS_RANGE
    return StudyProfile(
        daily_cap=profile.daily_cap,
        daily_minutes=profile.daily_minutes,
        seconds_per_item=profile.seconds_per_item,
        interval_bias=min(max(profile.interval_bias, low_bias), high_bias),
        target_retention=min(max(profile.target_retention, low_retention), high_retention),
        notify=profile.notify,
    )


def read_profile(conn: psycopg.Connection[Any], user_id: int) -> StudyProfile:
    """Return the stored profile of `user_id`, or DEFAULT_PROFILE when none is stored."""
    row = conn.execute(
        "SELECT daily_cap, daily_minutes, seconds_per_item, interval_bias, target_retention, notify "
        "FROM study_profile WHERE user_id = %s",
        (user_id,),
    ).fetchone()
    if row is None:
        return DEFAULT_PROFILE
    return StudyProfile(
        daily_cap=int(row[0]),
        daily_minutes=int(row[1]),
        seconds_per_item=float(row[2]),
        interval_bias=float(row[3]),
        target_retention=float(row[4]),
        notify=bool(row[5]),
    )


def write_profile(
    conn: psycopg.Connection[Any], user_id: int, profile: StudyProfile
) -> StudyProfile:
    """Store `profile` for `user_id` after clamping it, and return the stored values.

    The row is upserted: the first write creates it, later writes replace its values.
    """
    stored = clamp_profile(profile)
    conn.execute(
        "INSERT INTO study_profile "
        "(user_id, target_retention, daily_minutes, daily_cap, seconds_per_item, interval_bias, notify) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s) "
        "ON CONFLICT (user_id) DO UPDATE SET "
        "target_retention = EXCLUDED.target_retention, "
        "daily_minutes = EXCLUDED.daily_minutes, "
        "daily_cap = EXCLUDED.daily_cap, "
        "seconds_per_item = EXCLUDED.seconds_per_item, "
        "interval_bias = EXCLUDED.interval_bias, "
        "notify = EXCLUDED.notify",
        (
            user_id,
            stored.target_retention,
            stored.daily_minutes,
            stored.daily_cap,
            stored.seconds_per_item,
            stored.interval_bias,
            stored.notify,
        ),
    )
    return stored
