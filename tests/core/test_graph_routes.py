"""Graph routes (T12): the three read routes return what the caller may see, against a real Postgres.

Each test gets its own migrated scratch database. Two users (ana, bob) hold tokens; the routes take
the user id from the token only.
"""

from __future__ import annotations

from typing import Any

import psycopg
from fastapi.testclient import TestClient
from kata_core.graph.concepts import upsert_source
from kata_core.graph.points import upsert_point
from support.concepts import seed_concept
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

MODEL = "m1"
PROMPT = "p1"
PAGE = "page-1"
URL = "https://example.test/a"
ANA_PRIVATE_Q = "Ana private question?"
CLAIM_SOURCE = "Ana's notes"


def _point_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "question": "What is mitosis?",
        "answer": "Cell division into two nuclei.",
        "level": "core",
        "type": "recall",
        "claim_source": None,
        "scope": "private",
    }
    row.update(overrides)
    row.setdefault("quote", f"Quote of {row['question']}")
    return row


def _seed_ana_private_claim(conn: psycopg.Connection[Any], ana_id: int) -> tuple[int, int]:
    """Seed one concept with one private claim point of ana, plus ana's source of the page.

    Return (concept_id, ana's source id).
    """
    concept = seed_concept(conn, "Mitosis", ana_id, topic_path=["Biology"])
    source = upsert_source(conn, ana_id, PAGE, URL, "A")
    upsert_point(
        conn,
        ana_id,
        concept,
        _point_row(question=ANA_PRIVATE_Q, claim_source=CLAIM_SOURCE),
        source,
        MODEL,
        PROMPT,
    )
    return concept, source


def test_three_routes_return_seeded_data_to_owner(db: ScratchDatabase, client: TestClient) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    with db.connect() as conn:
        concept, _ = _seed_ana_private_claim(conn, ana_id)

    topics = client.get("/v1/graph/topics", headers=ana)
    assert topics.status_code == 200
    roots = topics.json()
    assert [root["name"] for root in roots] == ["Biology"]
    # The category node holds the topic node, which lists the concept.
    assert [c["name"] for c in roots[0]["children"][0]["concepts"]] == ["Mitosis"]

    detail = client.get(f"/v1/graph/concepts/{concept}", headers=ana)
    assert detail.status_code == 200
    point = detail.json()["points"][0]
    assert point["question"] == ANA_PRIVATE_Q
    assert point["claim_source"] == CLAIM_SOURCE
    assert point["private"] is True

    page = client.get("/v1/graph/pages", params={"page_key": PAGE}, headers=ana)
    assert page.status_code == 200
    body = page.json()
    assert body["page_key"] == PAGE
    assert [p["question"] for p in body["points"]] == [ANA_PRIVATE_Q]
    assert [c["name"] for c in body["concepts"]] == ["Mitosis"]


def test_no_token_gives_401_on_all_three_routes(db: ScratchDatabase, client: TestClient) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    with db.connect() as conn:
        concept, _ = _seed_ana_private_claim(conn, ana_id)

    assert client.get("/v1/graph/topics").status_code == 401
    assert client.get(f"/v1/graph/concepts/{concept}").status_code == 401
    assert client.get("/v1/graph/pages", params={"page_key": PAGE}).status_code == 401


def test_other_user_never_sees_private_point(db: ScratchDatabase, client: TestClient) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    _, bob = bearer_and_user(db, "bob")
    with db.connect() as conn:
        concept, _ = _seed_ana_private_claim(conn, ana_id)

    detail = client.get(f"/v1/graph/concepts/{concept}", headers=bob)
    assert detail.status_code == 404
    assert ANA_PRIVATE_Q not in detail.text

    page = client.get("/v1/graph/pages", params={"page_key": PAGE}, headers=bob)
    assert page.status_code == 200
    assert page.json()["points"] == []
    assert ANA_PRIVATE_Q not in page.text

    topics = client.get("/v1/graph/topics", headers=bob)
    assert topics.status_code == 200
    assert ANA_PRIVATE_Q not in topics.text
    assert [c for root in topics.json() for c in root["concepts"]] == []


def test_unknown_concept_gives_404_and_missing_page_key_gives_422(
    db: ScratchDatabase, client: TestClient
) -> None:
    _, ana = bearer_and_user(db, "ana")

    assert client.get("/v1/graph/concepts/999999999", headers=ana).status_code == 404
    assert client.get("/v1/graph/pages", headers=ana).status_code == 422
