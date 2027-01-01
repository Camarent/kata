"""Quiz sources and cached questions (migration 0022, M22).

A source is one fetched text, keyed by (url, text_sha256); fetching the same text again returns the
same row. Questions are cached per source, so a second write of the same questions adds no rows.
Sources are shared by all users; each question carries the `owner_user_id` whose request made it.
"""

from __future__ import annotations

from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from kata_core.quiz.allowlist import url_host
from kata_core.quiz.scope import source_key
from kata_core.storage.quiz_sources import TRUSTED

MINI_QUIZ_MAX = 5
# Rows fetched per SQL page by list_mini_questions; bounds memory whatever the stored volume.
MINI_QUIZ_PAGE = 50


def put_source(
    conn: psycopg.Connection[Any],
    url: str,
    tier: int,
    licence: str,
    revision: str | None,
    text_sha256: str,
) -> int:
    """Store one fetched source and return its id; the same (url, text_sha256) returns the same id.

    Refuses an empty licence: every source records the licence it is published under.
    """
    if not licence.strip():
        raise ValueError("a quiz source needs a licence")
    row = conn.execute(
        "INSERT INTO quiz_source (url, tier, licence, revision, text_sha256, fetched_at) "
        "VALUES (%s, %s, %s, %s, %s, now()) "
        "ON CONFLICT (url, text_sha256) DO UPDATE SET "
        "tier = EXCLUDED.tier, licence = EXCLUDED.licence, revision = EXCLUDED.revision, "
        "fetched_at = EXCLUDED.fetched_at "
        "RETURNING id",
        (url, tier, licence, revision, text_sha256),
    ).fetchone()
    assert row is not None
    return int(row[0])


def put_questions(
    conn: psycopg.Connection[Any],
    source_id: int,
    questions: list[dict[str, Any]],
    owner_user_id: int,
) -> int:
    """Cache the questions of one source for `owner_user_id`; a question already cached for that
    owner and source is skipped. An item may carry `point_id`: the kg point a page question came from.

    Returns the number of rows added by this call.
    """
    added = 0
    for item in questions:
        cursor = conn.execute(
            "INSERT INTO quiz_question "
            "(source_id, owner_user_id, question, choices, answer_index, quote, point_id) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s) "
            "ON CONFLICT (source_id, owner_user_id, question) DO NOTHING",
            (
                source_id,
                owner_user_id,
                item["question"],
                Jsonb(item["choices"]),
                item["answer_index"],
                item["quote"],
                item.get("point_id"),
            ),
        )
        added += cursor.rowcount
    return added


def list_questions(conn: psycopg.Connection[Any], limit: int) -> list[dict[str, Any]]:
    """Return up to `limit` cached questions, never more than MINI_QUIZ_MAX of them."""
    capped = max(0, min(limit, MINI_QUIZ_MAX))
    rows = conn.execute(
        "SELECT source_id, question, choices, answer_index, quote FROM quiz_question "
        "ORDER BY id LIMIT %s",
        (capped,),
    ).fetchall()
    return [
        {
            "source_id": int(row[0]),
            "question": row[1],
            "choices": list(row[2]),
            "answer_index": int(row[3]),
            "quote": row[4],
        }
        for row in rows
    ]


def list_mini_questions(
    conn: psycopg.Connection[Any],
    user_id: int,
    limit: int,
    source_keys: frozenset[str] | None = None,
) -> list[dict[str, Any]]:
    """Return up to `limit` cached questions `user_id` may see, with source link, tier and licence.

    Only questions `user_id` owns are considered; a question with no owner is never served.
    A question is served only when its source host is a trusted row of `user_id`; a source URL
    whose host cannot be read matches no row and is not served.
    When `source_keys` is given, only questions whose source `source_key` is in it are served.
    Tier 1 questions come first; higher tiers (tier 2 first) only fill the gap below the limit.
    The answer index is left out: the client never sees it.
    Capped at MINI_QUIZ_MAX like `list_questions`. Page questions (with a `point_id`) are left out:
    `list_page_rows` serves them.
    """
    capped = max(0, min(limit, MINI_QUIZ_MAX))
    # The SQL only pre-filters by substring; url_host is the one parser that decides the host.
    # Rows come in bounded pages so the cost does not grow with the stored questions.
    served: list[dict[str, Any]] = []
    offset = 0
    while len(served) < capped:
        rows = conn.execute(
            "SELECT q.id, q.question, q.choices, s.url, s.tier, s.licence, a.host "
            "FROM quiz_question q "
            "JOIN quiz_source s ON s.id = q.source_id "
            "JOIN quiz_allowed_source a ON a.user_id = %s AND a.status = %s "
            "AND position(a.host in lower(s.url)) > 0 "
            "WHERE q.owner_user_id = %s AND q.point_id IS NULL "
            "ORDER BY s.tier, q.id, a.host LIMIT %s OFFSET %s",
            (user_id, TRUSTED, user_id, MINI_QUIZ_PAGE, offset),
        ).fetchall()
        for row in rows:
            if len(served) >= capped:
                break
            if url_host(row[3]) != row[6]:
                continue
            if source_keys is not None and source_key(row[3]) not in source_keys:
                continue
            served.append(
                {
                    "id": int(row[0]),
                    "question": row[1],
                    "choices": list(row[2]),
                    "source_url": row[3],
                    "tier": int(row[4]),
                    "licence": row[5],
                }
            )
        if len(rows) < MINI_QUIZ_PAGE:
            break
        offset += MINI_QUIZ_PAGE
    return served


def get_question(conn: psycopg.Connection[Any], question_id: int) -> dict[str, Any] | None:
    """Return one cached question with its answer index, or None when no such question exists.

    `point_id` is the kg point a page question came from, None for a source question.
    """
    row = conn.execute(
        "SELECT id, question, choices, answer_index, quote, owner_user_id, point_id "
        "FROM quiz_question WHERE id = %s",
        (question_id,),
    ).fetchone()
    if row is None:
        return None
    return {
        "id": int(row[0]),
        "question": str(row[1]),
        "choices": list(row[2]),
        "answer_index": int(row[3]),
        "quote": str(row[4]),
        "owner_user_id": None if row[5] is None else int(row[5]),
        "point_id": None if row[6] is None else int(row[6]),
    }


def list_page_rows(conn: psycopg.Connection[Any], user_id: int) -> list[dict[str, Any]]:
    """Return every stored page question of `user_id`, in point order, with its page and hash.

    Freshness and trust are decided by the caller (see page_quiz.serve_page_rows); this reads only.
    shortcut: reads all of the owner's page rows per call; bound it by page when the rows grow.
    """
    rows = conn.execute(
        "SELECT q.id, q.question, q.choices, s.url, s.tier, s.licence, s.text_sha256, q.point_id "
        "FROM quiz_question q JOIN quiz_source s ON s.id = q.source_id "
        "WHERE q.owner_user_id = %s AND q.point_id IS NOT NULL ORDER BY q.point_id, q.id",
        (user_id,),
    ).fetchall()
    return [
        {
            "id": int(row[0]),
            "question": row[1],
            "choices": list(row[2]),
            "source_url": row[3],
            "tier": int(row[4]),
            "licence": row[5],
            "text_sha256": str(row[6]),
            "point_id": int(row[7]),
        }
        for row in rows
    ]


def list_page_keys(conn: psycopg.Connection[Any], user_id: int) -> list[str]:
    """Return the page keys of `user_id`'s scanned pages, newest scan first."""
    rows = conn.execute(
        "SELECT page_key FROM kg_sources WHERE user_id = %s ORDER BY id DESC",
        (user_id,),
    ).fetchall()
    return [str(row[0]) for row in rows]


def point_concept_id(conn: psycopg.Connection[Any], point_id: int) -> int | None:
    """Return the concept of a kg point, or None when the point has none or does not exist."""
    row = conn.execute("SELECT concept_id FROM kg_points WHERE id = %s", (point_id,)).fetchone()
    if row is None or row[0] is None:
        return None
    return int(row[0])


def source_text_sha256(conn: psycopg.Connection[Any], source_id: int) -> str | None:
    """Return the stored SHA-256 of a quiz source's text, or None when no such source exists."""
    row = conn.execute("SELECT text_sha256 FROM quiz_source WHERE id = %s", (source_id,)).fetchone()
    if row is None:
        return None
    return str(row[0])
