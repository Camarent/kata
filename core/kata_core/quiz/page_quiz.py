"""Page quiz: choice questions built from the points of one scanned page, with no model call.

A point gives one question: its question text, its answer as the right choice, and its quote. The
other choices are distinct answers of other points of the same page. A page with fewer than
MIN_DISTINCT_ANSWERS distinct answers gives no page questions.

The questions are stored as a quiz source per page and points state (tier ONE, licence PAGE_LICENCE),
with the hash of the points as the source's text_sha256. A stored question is served only while that
hash still matches the current points of its page, so a rescan that changes the points stops serving
the old rows.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import psycopg

from kata_core.graph.reads import page_view
from kata_core.quiz.scope import source_key
from kata_core.storage.quiz import (
    list_page_keys,
    list_page_rows,
    put_questions,
    put_source,
)
from kata_core.study.reports import reported_point_ids

PAGE_LICENCE = "Your page"
PAGE_TIER = 1
MIN_DISTINCT_ANSWERS = 3
DISTRACTORS = 3
WEB_PREFIXES = ("http://", "https://")


def page_key_of(url: str) -> str:
    """Return `url` without its fragment: the page the points of a page are filed under."""
    parts = urlsplit(url.strip())
    return urlunsplit(parts._replace(fragment=""))


def _usable(point: dict[str, Any]) -> bool:
    return all(
        isinstance(point[key], str) and point[key] for key in ("question", "answer", "quote")
    )


def page_points(conn: psycopg.Connection[Any], user_id: int, page_url: str) -> list[dict[str, Any]]:
    """Return the usable points of the page the caller may see and has not reported, by id."""
    view = page_view(conn, user_id, page_key_of(page_url))
    reported = reported_point_ids(conn, user_id)
    return sorted(
        (p for p in view["points"] if p["id"] not in reported and _usable(p)),
        key=lambda p: int(p["id"]),
    )


def page_text_sha256(points: list[dict[str, Any]]) -> str:
    """Return the SHA-256 over the sorted point ids, questions and answers of `points`."""
    payload = json.dumps(
        [[p["id"], p["question"], p["answer"]] for p in points],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def build_page_questions(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return one choice question per point, in point order; [] below MIN_DISTINCT_ANSWERS answers.

    The distractors are the first DISTRACTORS distinct other answers in sorted order. The right
    choice sits at the position `point_id` modulo the choice count, so the order is deterministic.
    """
    if len({p["answer"] for p in points}) < MIN_DISTINCT_ANSWERS:
        return []
    questions: list[dict[str, Any]] = []
    for point in points:
        others = sorted({p["answer"] for p in points if p["answer"] != point["answer"]})
        distractors = others[:DISTRACTORS]
        slot = int(point["id"]) % (len(distractors) + 1)
        choices = distractors[:slot] + [point["answer"]] + distractors[slot:]
        questions.append(
            {
                "point_id": int(point["id"]),
                "question": point["question"],
                "choices": choices,
                "answer_index": slot,
                "quote": point["quote"],
            }
        )
    return questions


def store_page_questions(conn: psycopg.Connection[Any], user_id: int, page_url: str) -> int:
    """Build and store the page questions of `page_url` for `user_id`; return how many were built.

    Nothing is stored below the minimum, and 0 is returned.
    """
    points = page_points(conn, user_id, page_url)
    questions = build_page_questions(points)
    if not questions:
        return 0
    source_id = put_source(
        conn, page_key_of(page_url), PAGE_TIER, PAGE_LICENCE, None, page_text_sha256(points)
    )
    put_questions(conn, source_id, questions, user_id)
    return len(questions)


def store_scanned_page_questions(
    conn: psycopg.Connection[Any], user_id: int, size: int, source_keys: frozenset[str] | None
) -> None:
    """Build the page questions of the caller's scanned pages until `size` questions are built.

    Pages are tried newest scan first. With `source_keys`, only pages whose `source_key` is in it
    are built; a page key that `source_key` rejects is skipped.
    """
    # shortcut: every call re-reads the points of each page it builds; keep a build index when pages grow.
    built = 0
    for page_key in list_page_keys(conn, user_id):
        if built >= size:
            break
        try:
            key = source_key(page_key)
        except ValueError:
            continue
        if not page_key.startswith(WEB_PREFIXES) or (
            source_keys is not None and key not in source_keys
        ):
            continue
        built += store_page_questions(conn, user_id, page_key)


def serve_page_rows(
    conn: psycopg.Connection[Any],
    user_id: int,
    source_keys: frozenset[str] | None,
) -> list[dict[str, Any]]:
    """Return the fresh stored page questions `user_id` may be served, in point order.

    A row is fresh only when its hash equals the current hash of its page. The page's host need not
    be trusted. When `source_keys` is given, only pages whose `source_key` is in it are served.
    """
    current: dict[str, str] = {}
    served: list[dict[str, Any]] = []
    for row in list_page_rows(conn, user_id):
        url = row["source_url"]
        if source_keys is not None and source_key(url) not in source_keys:
            continue
        if url not in current:
            current[url] = page_text_sha256(page_points(conn, user_id, url))
        if current[url] != row["text_sha256"]:
            continue
        served.append(
            {
                "id": row["id"],
                "question": row["question"],
                "choices": row["choices"],
                "source_url": url,
                "tier": row["tier"],
                "licence": row["licence"],
            }
        )
    return served
