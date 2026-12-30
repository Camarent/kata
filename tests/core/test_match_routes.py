"""Match routes: open questions, accept or reject, the merges of a concept, and undo, through the app.

Each test gets its own migrated scratch database. Every route takes the user id from the token.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import psycopg
from fastapi.testclient import TestClient
from kata_core.graph.concept_vectors import refresh_vector
from kata_core.graph.concepts import upsert_source
from kata_core.graph.identity import ensure_concept, ensure_topic_path
from kata_core.graph.merges import merge, undo_merge
from kata_core.graph.points import upsert_point
from kata_core.retrieval.embedder import FakeEmbedder
from kata_core.storage.concepts import create_concept
from support.concepts import concept_merged_into
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

from kata_worker.handlers.scan_match import Judged, run_match
from kata_worker.match_prompt import PROMPT_VERSION, MatchSide

MODEL = "m1"
PROMPT = "p1"
QUOTE = "Mitosis is cell division."
PRIVATE_QUOTE = "Owner-only quote about mitosis."
DIMENSIONS = 384


def _two_concepts(conn: psycopg.Connection[Any]) -> tuple[int, int]:
    """Return (canonical id 'Mitosis', id 'Cell division')."""
    topic = ensure_topic_path(conn, ["Biology"])
    canonical = ensure_concept(conn, "Mitosis", topic, MODEL, PROMPT)
    other = ensure_concept(conn, "Cell division", topic, MODEL, PROMPT)
    return canonical, other


def _open_question(conn: psycopg.Connection[Any], from_id: int, to_id: int) -> int:
    row = conn.execute(
        "INSERT INTO kg_match_questions (from_concept_id, to_concept_id, answer, quote, model, "
        "prompt_version) VALUES (%s, %s, 'same', %s, %s, %s) RETURNING id",
        (from_id, to_id, QUOTE, MODEL, PROMPT),
    ).fetchone()
    assert row is not None
    return int(row[0])


def test_open_question_is_listed_then_accepted_and_gone(
    db: ScratchDatabase, client: TestClient
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    with db.connect() as conn:
        canonical, other = _two_concepts(conn)
        question = _open_question(conn, other, canonical)

    listed = client.get("/v1/graph/match/questions", headers=ana)
    assert listed.status_code == 200
    assert [q["id"] for q in listed.json()] == [question]
    assert listed.json()[0]["quote"] == QUOTE

    accepted = client.post(f"/v1/graph/match/questions/{question}/accept", headers=ana)
    assert accepted.status_code == 200
    assert accepted.json() == {"id": question, "state": "accepted"}
    assert client.get("/v1/graph/match/questions", headers=ana).json() == []
    with db.connect() as conn:
        assert concept_merged_into(conn, ana_id, canonical) == other


def test_reject_marks_question_and_applies_nothing(db: ScratchDatabase, client: TestClient) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    with db.connect() as conn:
        canonical, other = _two_concepts(conn)
        question = _open_question(conn, other, canonical)

    rejected = client.post(f"/v1/graph/match/questions/{question}/reject", headers=ana)
    assert rejected.status_code == 200
    assert rejected.json() == {"id": question, "state": "rejected"}
    with db.connect() as conn:
        assert concept_merged_into(conn, ana_id, other) is None


def test_accepting_an_undone_merge_pair_closes_the_question_without_a_write(
    db: ScratchDatabase, client: TestClient
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    with db.connect() as conn:
        canonical, other = _two_concepts(conn)
        merge_id = merge(conn, "concept", canonical, other, ana_id)
        undo_merge(conn, "concept", merge_id, ana_id)
        question = _open_question(conn, other, canonical)

    accept = client.post(f"/v1/graph/match/questions/{question}/accept", headers=ana)
    assert accept.status_code == 200
    assert accept.json() == {"id": question, "state": "accepted"}
    listed = client.get("/v1/graph/match/questions", headers=ana)
    assert listed.json() == []
    with db.connect() as conn:
        assert concept_merged_into(conn, ana_id, other) is None


def test_unknown_question_gives_404(db: ScratchDatabase, client: TestClient) -> None:
    _, ana = bearer_and_user(db, "ana")

    assert client.post("/v1/graph/match/questions/999999/accept", headers=ana).status_code == 404
    assert client.post("/v1/graph/match/questions/999999/reject", headers=ana).status_code == 404


def test_answered_question_gives_409_for_the_other_answer(
    db: ScratchDatabase, client: TestClient
) -> None:
    _, ana = bearer_and_user(db, "ana")
    with db.connect() as conn:
        canonical, other = _two_concepts(conn)
        question = _open_question(conn, other, canonical)

    assert (
        client.post(f"/v1/graph/match/questions/{question}/reject", headers=ana).status_code == 200
    )
    accept = client.post(f"/v1/graph/match/questions/{question}/accept", headers=ana)
    assert accept.status_code == 409


def test_concept_merges_list_shows_quote_model_prompt_and_undone_state(
    db: ScratchDatabase, client: TestClient
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    with db.connect() as conn:
        canonical, other = _two_concepts(conn)
        merge_id = merge(
            conn,
            "concept",
            canonical,
            other,
            ana_id,
            quote=QUOTE,
            model=MODEL,
            prompt_version=PROMPT,
        )

    merges = client.get(f"/v1/graph/concepts/{canonical}/merges", headers=ana)
    assert merges.status_code == 200
    assert merges.json() == [
        {
            "id": merge_id,
            "canonical_id": canonical,
            "merged_id": other,
            "quote": QUOTE,
            "model": MODEL,
            "prompt_version": PROMPT,
            "undone": False,
        }
    ]

    one = client.get(f"/v1/graph/merges/{merge_id}", headers=ana)
    assert one.status_code == 200
    assert one.json()["quote"] == QUOTE

    client.post(f"/v1/graph/merges/{merge_id}/undo", headers=ana)
    after = client.get(f"/v1/graph/concepts/{canonical}/merges", headers=ana).json()
    assert [m["undone"] for m in after] == [True]


def test_undo_restores_the_merged_concept(db: ScratchDatabase, client: TestClient) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    with db.connect() as conn:
        canonical, other = _two_concepts(conn)
        merge_id = merge(
            conn,
            "concept",
            canonical,
            other,
            ana_id,
            quote=QUOTE,
            model=MODEL,
            prompt_version=PROMPT,
        )
        assert concept_merged_into(conn, ana_id, other) == canonical

    undone = client.post(f"/v1/graph/merges/{merge_id}/undo", headers=ana)
    assert undone.status_code == 200
    assert undone.json()["undone"] is True
    with db.connect() as conn:
        assert concept_merged_into(conn, ana_id, other) is None


def test_unknown_concept_and_merge_give_404(db: ScratchDatabase, client: TestClient) -> None:
    _, ana = bearer_and_user(db, "ana")

    assert client.get("/v1/graph/concepts/999999/merges", headers=ana).status_code == 404
    assert client.get("/v1/graph/merges/999999", headers=ana).status_code == 404
    assert client.post("/v1/graph/merges/999999/undo", headers=ana).status_code == 404


def test_open_question_list_hides_a_question_with_another_users_concept(
    db: ScratchDatabase, client: TestClient
) -> None:
    _, ana = bearer_and_user(db, "ana")
    bob_id, bob = bearer_and_user(db, "bob")
    with db.connect() as conn:
        canonical, other = _two_concepts(conn)
        secret = create_concept(conn, ensure_topic_path(conn, ["Biology"]), "Secret", bob_id)
        shared_question = _open_question(conn, other, canonical)
        private_question = _open_question(conn, other, secret)

    ana_list = client.get("/v1/graph/match/questions", headers=ana).json()
    bob_list = client.get("/v1/graph/match/questions", headers=bob).json()
    assert [q["id"] for q in ana_list] == [shared_question]
    assert [q["id"] for q in bob_list] == [shared_question, private_question]


def test_owner_private_quote_is_not_stored_in_a_question_another_user_reads(
    db: ScratchDatabase, client: TestClient
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _, bob = bearer_and_user(db, "bob")
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        canonical = ensure_concept(conn, "Mitosis", topic, MODEL, PROMPT)
        other = ensure_concept(conn, "Cell division", topic, MODEL, PROMPT)
        source = upsert_source(conn, ana_id, "page-a", "https://example.org/a", "A")
        upsert_point(
            conn,
            ana_id,
            canonical,
            {
                "question": "What is mitosis?",
                "answer": "Private answer about mitosis.",
                "quote": PRIVATE_QUOTE,
                "level": "core",
                "type": "recall",
                "claim_source": None,
                "scope": "private",
            },
            source,
            MODEL,
            PROMPT,
        )
        embedder = FakeEmbedder(DIMENSIONS)
        refresh_vector(conn, ana_id, embedder, canonical)
        refresh_vector(conn, ana_id, embedder, other)

        def echoing(first: MatchSide, candidates: Sequence[MatchSide]) -> Judged:
            """An unsure judge that repeats the quotes it was shown; the reason is stored as the question quote."""
            reply = "\n".join(
                f"ANSWER: {number} | same | confidence: low | reason: one concept {first.quote} {side.quote}"
                for number, side in enumerate(candidates, start=1)
            )
            return Judged(reply, "fake-engine")

        run_match(conn, ana_id, embedder, echoing, canonical, 5, PROMPT_VERSION)

    listed = client.get("/v1/graph/match/questions", headers=bob)
    assert listed.status_code == 200
    question = listed.json()[0]
    assert len(listed.json()) == 1
    assert {question["from_concept_id"], question["to_concept_id"]} == {canonical, other}
    assert PRIVATE_QUOTE not in listed.text


def test_accept_and_reject_of_a_question_with_a_hidden_concept_give_404_and_change_nothing(
    db: ScratchDatabase, client: TestClient
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    bob_id, bob = bearer_and_user(db, "bob")
    with db.connect() as conn:
        _, other = _two_concepts(conn)
        secret = create_concept(conn, ensure_topic_path(conn, ["Biology"]), "Secret", bob_id)
        question = _open_question(conn, other, secret)

    assert (
        client.post(f"/v1/graph/match/questions/{question}/accept", headers=ana).status_code == 404
    )
    assert (
        client.post(f"/v1/graph/match/questions/{question}/reject", headers=ana).status_code == 404
    )
    still_open = client.get("/v1/graph/match/questions", headers=bob).json()
    assert [q["id"] for q in still_open] == [question]
    with db.connect() as conn:
        assert concept_merged_into(conn, ana_id, other) is None
        assert concept_merged_into(conn, bob_id, secret) is None


def test_another_users_merge_is_hidden_even_on_a_shared_concept(
    db: ScratchDatabase, client: TestClient
) -> None:
    _, ana = bearer_and_user(db, "ana")
    bob_id, bob = bearer_and_user(db, "bob")
    with db.connect() as conn:
        canonical, other = _two_concepts(conn)
        secret = create_concept(conn, ensure_topic_path(conn, ["Biology"]), "Secret", bob_id)
        merge_id = merge(conn, "concept", canonical, other, bob_id)

    assert client.get(f"/v1/graph/concepts/{canonical}/merges", headers=ana).json() == []
    assert client.get(f"/v1/graph/merges/{merge_id}", headers=ana).status_code == 404
    assert client.get(f"/v1/graph/concepts/{secret}/merges", headers=ana).status_code == 404
    assert client.get(f"/v1/graph/concepts/{canonical}/merges", headers=bob).json()[0]["id"] == (
        merge_id
    )


def test_undo_of_another_users_merge_gives_404_and_keeps_the_merge(
    db: ScratchDatabase, client: TestClient
) -> None:
    _, ana = bearer_and_user(db, "ana")
    bob_id, _ = bearer_and_user(db, "bob")
    with db.connect() as conn:
        canonical, other = _two_concepts(conn)
        merge_id = merge(conn, "concept", canonical, other, bob_id)

    undo = client.post(f"/v1/graph/merges/{merge_id}/undo", headers=ana)
    assert undo.status_code == 404
    with db.connect() as conn:
        assert concept_merged_into(conn, bob_id, other) == canonical


def test_no_token_gives_401(db: ScratchDatabase, client: TestClient) -> None:
    assert client.get("/v1/graph/match/questions").status_code == 401


def test_another_users_rowless_private_concept_is_404_on_detail_and_calibration(
    db: ScratchDatabase, client: TestClient
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    _, bob = bearer_and_user(db, "bob")
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        secret = create_concept(conn, topic, "Secret idea", ana_id)

    detail = client.get(f"/v1/graph/concepts/{secret}", headers=bob)
    assert detail.status_code == 404
    calibration = client.post("/study/calibration", json={"concept_id": secret}, headers=bob)
    assert calibration.status_code == 404
