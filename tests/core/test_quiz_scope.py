"""Quiz scope: source keys of addresses, and the page sources of a track, against a real migrated Postgres."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import date
from typing import Any

import psycopg
import pytest
from kata_core.planning.goals_store import add_source, create_goal
from kata_core.planning.tracks_store import create_track
from kata_core.quiz.scope import source_key, track_source_keys
from support.scratch_db import ScratchDatabase


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _track(conn: psycopg.Connection[Any], user_id: int, name: str) -> int:
    return create_track(conn, user_id, name, date(2027, 1, 31), 0, []).id


@pytest.mark.parametrize(
    ("url", "key"),
    [
        ("HTTPS://Example.COM/Path", "https://example.com/Path"),
        ("https://example.com/notes#section-2", "https://example.com/notes"),
        ("https://example.com/notes/", "https://example.com/notes"),
        ("https://example.com/", "https://example.com"),
        ("https://example.com/a?b=1&c=2", "https://example.com/a?b=1&c=2"),
        ("  https://example.com/a  ", "https://example.com/a"),
        ("https://User:Pw@Example.COM:8443/a", "https://User:Pw@example.com:8443/a"),
    ],
    ids=[
        "case",
        "fragment",
        "trailing-slash",
        "root-slash",
        "query-kept",
        "whitespace",
        "userinfo-kept",
    ],
)
def test_source_key_gives_one_comparison_form(url: str, key: str) -> None:
    assert source_key(url) == key


def test_track_source_keys_returns_keys_of_page_sources_only(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    goal = create_goal(conn, alice, _track(conn, alice, "Piano"), "Scales", None)
    assert goal is not None
    add_source(conn, alice, goal.id, "page", "https://Example.com/a/#top", "body")
    add_source(conn, alice, goal.id, "text", "https://example.com/text", "body")
    add_source(conn, alice, goal.id, "page", "not a web address", "body")
    add_source(conn, alice, goal.id, "page", "ftp://example.com/file", "body")
    add_source(conn, alice, goal.id, "page", "http://[draft", "body")
    add_source(conn, alice, goal.id, "page", "http://:80/no-host", "body")
    second = create_goal(conn, alice, goal.track_id, "Chords", None)
    assert second is not None
    add_source(conn, alice, second.id, "page", "http://example.com/b", "body")

    assert track_source_keys(conn, alice, goal.track_id) == {
        "https://example.com/a",
        "http://example.com/b",
    }


def test_track_source_keys_empty_set_when_no_page_sources(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    track = _track(conn, alice, "Piano")
    goal = create_goal(conn, alice, track, "Scales", None)
    assert goal is not None
    add_source(conn, alice, goal.id, "text", "https://example.com/text", "body")

    assert track_source_keys(conn, alice, track) == set()


def test_track_source_keys_none_for_foreign_or_missing_track(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    track = _track(conn, alice, "Piano")
    goal = create_goal(conn, alice, track, "Scales", None)
    assert goal is not None
    add_source(conn, alice, goal.id, "page", "https://example.com/a", "body")

    assert track_source_keys(conn, bob, track) is None
    assert track_source_keys(conn, alice, track + 999) is None
