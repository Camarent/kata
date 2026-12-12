"""Mini quiz tier fallback: tier 1 questions first, tier 2 only fills the gap below the limit."""

from __future__ import annotations

from kata_core.storage.quiz import list_mini_questions, put_questions, put_source
from support.scratch_db import ScratchDatabase

TIER_1_URL = "https://docs.python.org/3/library/json.html"
TIER_2_URL = "https://example.org/secondary/json.html"
LICENCE = "Python Software Foundation License (https://docs.python.org/3/license.html)"


def _seed_source(
    db: ScratchDatabase, url: str, tier: int, sha: str, prefix: str, count: int
) -> None:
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
        )


def _questions(db: ScratchDatabase, limit: int) -> list[str]:
    with db.connect() as conn:
        rows = list_mini_questions(conn, limit)
    return [str(row["question"]) for row in rows]


# Tier 2 is seeded first so that insertion order alone cannot pass the tier ordering.
def test_five_tier_1_questions_fill_the_limit_without_tier_2(db: ScratchDatabase) -> None:
    _seed_source(db, TIER_2_URL, 2, "b" * 64, "t2-", 3)
    _seed_source(db, TIER_1_URL, 1, "a" * 64, "t1-", 5)
    questions = _questions(db, 5)
    assert questions == [f"t1-{i}?" for i in range(5)]


def test_two_tier_1_questions_are_topped_up_with_tier_2(db: ScratchDatabase) -> None:
    _seed_source(db, TIER_2_URL, 2, "b" * 64, "t2-", 3)
    _seed_source(db, TIER_1_URL, 1, "a" * 64, "t1-", 2)
    questions = _questions(db, 5)
    assert questions == ["t1-0?", "t1-1?", "t2-0?", "t2-1?", "t2-2?"]
