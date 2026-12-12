"""Per-user allowed quiz sources, stored in `quiz_allowed_source` against a real Postgres."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.quiz.allowlist import Tier
from kata_core.storage.quiz_sources import (
    PENDING,
    REMOVED,
    TRUSTED,
    AllowedSource,
    allowed_tier,
    ensure_seeded,
    list_sources,
    remove_source,
    request_pending,
    trust_source,
)
from support.scratch_db import ScratchDatabase

TIER_ONE_HOST = "docs.python.org"
TIER_TWO_HOST = "en.wikipedia.org"
USER_HOST = "example.org"
TIER_ONE_URL = "https://docs.python.org/3/library/json.html"


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _insert_user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


@pytest.fixture
def user_id(conn: psycopg.Connection[Any]) -> int:
    return _insert_user(conn, "quiz-sources-user")


def _status_of(conn: psycopg.Connection[Any], user_id: int, host: str) -> str | None:
    row = conn.execute(
        "SELECT status FROM quiz_allowed_source WHERE user_id = %s AND host = %s",
        (user_id, host),
    ).fetchone()
    return None if row is None else str(row[0])


def test_ensure_seeded_adds_one_trusted_row_per_default_host(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    ensure_seeded(conn, user_id)

    rows = {source.host: source for source in list_sources(conn, user_id)}
    assert set(rows) == {
        "datatracker.ietf.org",
        "docs.python.org",
        "developer.mozilla.org",
        TIER_TWO_HOST,
    }
    assert all(source.status == TRUSTED for source in rows.values())
    assert rows[TIER_ONE_HOST].tier == Tier.ONE
    assert rows[TIER_TWO_HOST].tier == Tier.TWO


def test_ensure_seeded_twice_adds_no_rows(conn: psycopg.Connection[Any], user_id: int) -> None:
    ensure_seeded(conn, user_id)
    count_after_first = len(list_sources(conn, user_id))

    ensure_seeded(conn, user_id)

    assert len(list_sources(conn, user_id)) == count_after_first


def test_ensure_seeded_does_not_revive_a_removed_row(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    ensure_seeded(conn, user_id)
    remove_source(conn, user_id, TIER_TWO_HOST)

    ensure_seeded(conn, user_id)

    assert _status_of(conn, user_id, TIER_TWO_HOST) == REMOVED


def test_request_pending_adds_a_tier_two_pending_row(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    request_pending(conn, user_id, USER_HOST)

    assert list_sources(conn, user_id) == [
        AllowedSource(host=USER_HOST, tier=Tier.TWO, status=PENDING)
    ]


def test_request_pending_keeps_a_trusted_row_trusted(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    trust_source(conn, user_id, USER_HOST)

    request_pending(conn, user_id, USER_HOST)

    assert _status_of(conn, user_id, USER_HOST) == TRUSTED


def test_trust_source_gives_a_user_host_tier_two(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    trust_source(conn, user_id, USER_HOST)

    assert list_sources(conn, user_id) == [
        AllowedSource(host=USER_HOST, tier=Tier.TWO, status=TRUSTED)
    ]


def test_trust_source_keeps_tier_one_for_a_default_host(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    trust_source(conn, user_id, TIER_ONE_HOST)

    assert list_sources(conn, user_id) == [
        AllowedSource(host=TIER_ONE_HOST, tier=Tier.ONE, status=TRUSTED)
    ]


def test_trust_source_lowercases_a_mixed_case_host_so_allowed_tier_finds_it(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    trust_source(conn, user_id, "Example.ORG")

    assert list_sources(conn, user_id) == [
        AllowedSource(host=USER_HOST, tier=Tier.TWO, status=TRUSTED)
    ]
    assert allowed_tier(conn, user_id, "https://example.org/x") == Tier.TWO


def test_trust_source_revives_a_removed_row(conn: psycopg.Connection[Any], user_id: int) -> None:
    trust_source(conn, user_id, USER_HOST)
    remove_source(conn, user_id, USER_HOST)

    trust_source(conn, user_id, USER_HOST)

    assert _status_of(conn, user_id, USER_HOST) == TRUSTED


def test_remove_source_marks_the_row_removed(conn: psycopg.Connection[Any], user_id: int) -> None:
    trust_source(conn, user_id, USER_HOST)

    remove_source(conn, user_id, USER_HOST)

    assert _status_of(conn, user_id, USER_HOST) == REMOVED


def test_remove_source_leaves_an_unknown_host_without_a_row(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    remove_source(conn, user_id, USER_HOST)

    assert list_sources(conn, user_id) == []


def test_list_sources_returns_only_this_users_rows(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    other_user_id = _insert_user(conn, "other-user")
    trust_source(conn, user_id, USER_HOST)
    trust_source(conn, other_user_id, "other.example")

    assert [source.host for source in list_sources(conn, user_id)] == [USER_HOST]


def test_allowed_tier_returns_the_tier_of_a_trusted_host(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    ensure_seeded(conn, user_id)

    assert allowed_tier(conn, user_id, TIER_ONE_URL) == Tier.ONE


def test_allowed_tier_is_none_for_a_removed_host(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    ensure_seeded(conn, user_id)
    remove_source(conn, user_id, TIER_ONE_HOST)

    assert allowed_tier(conn, user_id, TIER_ONE_URL) is None


def test_allowed_tier_is_none_for_a_pending_host(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    request_pending(conn, user_id, USER_HOST)

    assert allowed_tier(conn, user_id, f"https://{USER_HOST}/page") is None


def test_allowed_tier_is_none_for_another_users_trusted_host(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    other_user_id = _insert_user(conn, "other-user")
    trust_source(conn, other_user_id, USER_HOST)

    assert allowed_tier(conn, user_id, f"https://{USER_HOST}/page") is None


@pytest.mark.parametrize(
    "url",
    [
        "http://docs.python.org/3/library/json.html",
        "https://docs.python.org.evil.example/3/library/json.html",
        "https://evil-docs.python.org/3/library/json.html",
        "https://docs.python.org:8443/3/library/json.html",
        "https://user@docs.python.org/3/library/json.html",
        "https://docs.python.org.:443/3/library/json.html",
        "not a url",
    ],
    ids=[
        "http",
        "suffix-lookalike",
        "prefix-lookalike",
        "other-port",
        "userinfo",
        "trailing-dot",
        "garbage",
    ],
)
def test_allowed_tier_is_none_for_a_url_outside_the_exact_https_host(
    conn: psycopg.Connection[Any], user_id: int, url: str
) -> None:
    ensure_seeded(conn, user_id)

    assert allowed_tier(conn, user_id, url) is None


def test_allowed_tier_accepts_https_on_explicit_port_443(
    conn: psycopg.Connection[Any], user_id: int
) -> None:
    ensure_seeded(conn, user_id)

    assert allowed_tier(conn, user_id, "https://docs.python.org:443/3/") == Tier.ONE
