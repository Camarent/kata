"""Two users, one concept: a private point of one user never reaches the other user's judge or embedding.

Runs against a real Postgres scratch database; every test gets its own migrated database. The embedder
and the judge are fakes that record what they are given.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import psycopg
from kata_core.graph.concept_vectors import concept_text, refresh_vector
from kata_core.graph.concepts import upsert_source
from kata_core.graph.identity import ensure_concept, ensure_topic_path
from kata_core.graph.points import upsert_point
from kata_core.retrieval.embedder import FakeEmbedder
from kata_core.storage.users import create_user

from kata_worker.handlers.scan_match import Judged, run_match
from kata_worker.match_prompt import PROMPT_VERSION, MatchSide
from support.scratch_db import ScratchDatabase

DIMENSIONS = 384
MODEL = "two-users-model"
PROMPT = "two-users-prompt-v1"
FIRST_ANSWER = "The first user's private answer."
SECOND_ANSWER = "The second user's own answer."


class RecordingEmbedder(FakeEmbedder):
    """A fake embedder that also records every text it is asked to embed."""

    def __init__(self) -> None:
        super().__init__(DIMENSIONS)
        self.texts: list[str] = []

    def embed(self, texts: list[str]) -> list[list[float]]:
        self.texts.extend(texts)
        return super().embed(texts)


class RecordingJudge:
    """Records each call's concept and candidates and answers new for each, so no answer is applied."""

    def __init__(self) -> None:
        self.sides: list[tuple[MatchSide, Sequence[MatchSide]]] = []

    def __call__(self, first: MatchSide, candidates: Sequence[MatchSide]) -> Judged:
        self.sides.append((first, candidates))
        return Judged(
            "\n".join(
                f"ANSWER: {number} | new | confidence: low | reason: unrelated"
                for number in range(1, len(candidates) + 1)
            ),
            "fake-engine",
        )


def _point_row(question: str, answer: str, scope: str) -> dict[str, Any]:
    return {
        "question": question,
        "answer": answer,
        "quote": f"Quote for {question}",
        "level": "core",
        "type": "recall",
        "claim_source": None,
        "scope": scope,
    }


def _users_and_source(conn: psycopg.Connection[Any]) -> tuple[int, int, int, int]:
    """Return (first user, second user, first user's source, second user's source)."""
    first = create_user(conn, "first")
    second = create_user(conn, "second")
    first_source = upsert_source(conn, first, "page-a", "https://example.test/a", "A")
    second_source = upsert_source(conn, second, "page-b", "https://example.test/b", "B")
    return first, second, first_source, second_source


def _own_concept(conn: psycopg.Connection[Any], owner: int, name: str) -> int:
    topic = ensure_topic_path(conn, ["Biology"])
    concept = ensure_concept(conn, name, topic, MODEL, PROMPT)
    conn.execute("UPDATE concepts SET owner_user_id = %s WHERE id = %s", (owner, concept))
    return concept


def test_public_point_on_an_owned_concept_is_owned_by_the_scanning_user(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        first, second, first_source, _ = _users_and_source(conn)
        mitosis = _own_concept(conn, first, "Mitosis")
        point = upsert_point(
            conn,
            first,
            mitosis,
            _point_row("What is mitosis?", FIRST_ANSWER, "public"),
            first_source,
            MODEL,
            PROMPT,
        )
        owner = conn.execute(
            "SELECT owner_user_id FROM kg_points WHERE id = %s", (point,)
        ).fetchone()
        second_text = concept_text(conn, second, mitosis)

    assert owner == (first,)
    assert FIRST_ANSWER not in second_text


def test_judge_sees_only_shared_points(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        first, second, first_source, second_source = _users_and_source(conn)
        topic = ensure_topic_path(conn, ["Biology"])
        mitosis = ensure_concept(conn, "Mitosis", topic, MODEL, PROMPT)
        division = ensure_concept(conn, "Cell division", topic, MODEL, PROMPT)
        upsert_point(
            conn,
            first,
            mitosis,
            _point_row("What is mitosis?", FIRST_ANSWER, "private"),
            first_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            second,
            division,
            _point_row("What is division?", SECOND_ANSWER, "private"),
            second_source,
            MODEL,
            PROMPT,
        )
        embedder = FakeEmbedder(DIMENSIONS)
        refresh_vector(conn, second, embedder, mitosis)
        refresh_vector(conn, second, embedder, division)
        judge = RecordingJudge()

        run_match(conn, second, embedder, judge, division, 5, PROMPT_VERSION)

    assert len(judge.sides) == 1
    scanned, candidate = judge.sides[0]
    # Only shared points reach the judge: the job owner's private answer does not, so the side falls back to its name.
    assert scanned == MatchSide(name="Cell division", description="Cell division", quote="")
    assert candidate == [MatchSide(name="Mitosis", description="Mitosis", quote="")]


def test_concept_text_and_embedding_hold_only_shared_points_and_the_job_owners_points(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        first, second, first_source, second_source = _users_and_source(conn)
        mitosis = _own_concept(conn, first, "Mitosis")
        upsert_point(
            conn,
            first,
            mitosis,
            _point_row("What is mitosis?", FIRST_ANSWER, "private"),
            first_source,
            MODEL,
            PROMPT,
        )
        upsert_point(
            conn,
            second,
            mitosis,
            _point_row("What is mitosis for me?", SECOND_ANSWER, "private"),
            second_source,
            MODEL,
            PROMPT,
        )
        embedder = RecordingEmbedder()
        refresh_vector(conn, second, embedder, mitosis)
        text = concept_text(conn, second, mitosis)

    assert text == "Mitosis\n\nWhat is mitosis for me?\nThe second user's own answer."
    assert embedder.texts == [text]
    assert FIRST_ANSWER not in embedder.texts[0]
