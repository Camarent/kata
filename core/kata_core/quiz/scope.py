"""Quiz material scope: the page sources of a planning track, as comparable address keys.

`source_key` gives one comparison form of an address. `track_source_keys` returns the keys of the
http and https page sources of a track, so the quiz can tell which material the reader chose.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit, urlunsplit

import psycopg

from kata_core.planning.goals_store import list_goals, list_sources
from kata_core.planning.tracks_store import get_track

PAGE_KIND = "page"
WEB_SCHEMES = frozenset({"http", "https"})


def source_key(url: str) -> str:
    """Return the comparison form of `url`: scheme and host in lower case, no fragment, no trailing slash.

    The query and any userinfo are kept as written. Surrounding whitespace is ignored.
    """
    parts = urlsplit(url.strip())
    userinfo, at_sign, hostport = parts.netloc.rpartition("@")
    netloc = f"{userinfo}{at_sign}{hostport.lower()}"
    return urlunsplit((parts.scheme.lower(), netloc, parts.path.rstrip("/"), parts.query, ""))


def _is_web_address(label: str) -> bool:
    """True when `label` is an http or https address with a host; a malformed address is False."""
    try:
        parts = urlsplit(label.strip())
    except ValueError:
        return False
    return parts.scheme.lower() in WEB_SCHEMES and bool(parts.hostname)


def track_source_keys(
    conn: psycopg.Connection[Any], user_id: int, track_id: int
) -> set[str] | None:
    """Return the source keys of the page sources of the goals of a track of `user_id`.

    A source whose label is not an http or https address is left out. None when the track is
    missing or belongs to another user; an empty set when it has no page sources.
    """
    if get_track(conn, user_id, track_id) is None:
        return None
    keys: set[str] = set()
    for goal in list_goals(conn, user_id, track_id):
        for source in list_sources(conn, user_id, goal.id):
            if source.kind == PAGE_KIND and _is_web_address(source.label):
                keys.add(source_key(source.label))
    return keys
