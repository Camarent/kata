"""Mini quiz tier fallback: tier 1 questions first, tier 2 only fills the gap below the limit."""

from __future__ import annotations

from kata_core.storage.quiz import (
    MINI_QUIZ_PAGE,
    list_mini_questions,
    put_questions,
    put_source,
)
from kata_core.storage.quiz_sources import (
    TRUSTED,
    ensure_seeded,
    list_source_rows,
    request_pending,
    set_source_status,
)
from support.scratch_db import ScratchDatabase

TIER_1_URL = "https://docs.python.org/3/library/json.html"
TIER_2_URL = "https://example.org/secondary/json.html"
LICENCE = "Python Software Foundation License (https://docs.python.org/3/license.html)"


def _user(db: ScratchDatabase) -> int:
    """Create user `ana` with the default sources seeded as trusted; return the user id."""
    with db.connect() as conn:
        row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", ("ana",)).fetchone()
        assert row is not None
        user_id = int(row[0])
        ensure_seeded(conn, user_id)
    return user_id


def _trust(db: ScratchDatabase, user_id: int, host: str) -> None:
    """Ask for `host` as a pending source, then mark it trusted, as the owner does."""
    with db.connect() as conn:
        request_pending(conn, user_id, host)
        row_id = next(
            row_id for row_id, source in list_source_rows(conn, user_id) if source.host == host
        )
        set_source_status(conn, user_id, row_id, TRUSTED)


def _seed_source(
    db: ScratchDatabase, user_id: int, url: str, tier: int, sha: str, prefix: str, count: int
) -> None:
    """Cache `count` questions of `url` owned by `user_id`."""
    with db.connect() as conn:
        source_id = put_source(conn, url, tier, LICENCE, None, sha)
        put_questions(
            conn,
            source_id,
            [
                {
                    "question": f"{prefix}{i}?",
                    "choices": ["x", "y"],
                    "answer_index": 0,
                    "quote": "q",
                }
                for i in range(count)
            ],
            owner_user_id=user_id,
        )


def _questions(db: ScratchDatabase, user_id: int, limit: int) -> list[str]:
    with db.connect() as conn:
        rows = list_mini_questions(conn, user_id, limit)
    return [str(row["question"]) for row in rows]


# Tier 2 is seeded first so that insertion order alone cannot pass the tier ordering.
def test_five_tier_1_questions_fill_the_limit_without_tier_2(db: ScratchDatabase) -> None:
    user_id = _user(db)
    _trust(db, user_id, "example.org")
    _seed_source(db, user_id, TIER_2_URL, 2, "b" * 64, "t2-", 3)
    _seed_source(db, user_id, TIER_1_URL, 1, "a" * 64, "t1-", 5)
    questions = _questions(db, user_id, 5)
    assert questions == [f"t1-{i}?" for i in range(5)]


def test_two_tier_1_questions_are_topped_up_with_tier_2(db: ScratchDatabase) -> None:
    user_id = _user(db)
    _trust(db, user_id, "example.org")
    _seed_source(db, user_id, TIER_2_URL, 2, "b" * 64, "t2-", 3)
    _seed_source(db, user_id, TIER_1_URL, 1, "a" * 64, "t1-", 2)
    questions = _questions(db, user_id, 5)
    assert questions == ["t1-0?", "t1-1?", "t2-0?", "t2-1?", "t2-2?"]


def test_tier_2_host_the_user_never_trusted_is_not_served(db: ScratchDatabase) -> None:
    user_id = _user(db)
    _seed_source(db, user_id, TIER_2_URL, 2, "b" * 64, "t2-", 3)
    assert _questions(db, user_id, 5) == []


def test_url_without_a_readable_host_is_not_served(db: ScratchDatabase) -> None:
    user_id = _user(db)
    _seed_source(db, user_id, "docs.python.org/3/library/json.html", 1, "a" * 64, "t1-", 2)
    assert _questions(db, user_id, 5) == []


def test_trusted_host_with_query_or_fragment_is_served(db: ScratchDatabase) -> None:
    user_id = _user(db)
    _trust(db, user_id, "example.org")
    _seed_source(db, user_id, "https://example.org?x=1", 1, "a" * 64, "q-", 1)
    _seed_source(db, user_id, "https://example.org/page#frag", 1, "b" * 64, "f-", 1)
    assert _questions(db, user_id, 5) == ["q-0?", "f-0?"]


def test_decoy_host_and_http_url_are_not_served(db: ScratchDatabase) -> None:
    user_id = _user(db)
    _trust(db, user_id, "example.org")
    _seed_source(db, user_id, "https://evil-example.org.example/page", 1, "a" * 64, "d1-", 1)
    _seed_source(db, user_id, "http://example.org/page", 1, "b" * 64, "d2-", 1)
    assert _questions(db, user_id, 5) == []


def test_decoys_beyond_one_page_do_not_hide_valid_questions(db: ScratchDatabase) -> None:
    user_id = _user(db)
    _trust(db, user_id, "example.org")
    _seed_source(
        db, user_id, "https://evil-example.org.example/p", 1, "a" * 64, "d-", MINI_QUIZ_PAGE + 5
    )
    _seed_source(db, user_id, "https://example.org/p", 2, "b" * 64, "ok-", 2)
    assert _questions(db, user_id, 5) == ["ok-0?", "ok-1?"]
