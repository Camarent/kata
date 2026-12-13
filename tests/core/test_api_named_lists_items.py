"""API `GET /v1/lists/{list_id}/items`: the owner gets the visible items in label order with their topic
label; another user, a missing token and an unknown list id do not get the items. Real migrated Postgres."""

from __future__ import annotations

from fastapi.testclient import TestClient
from kata_core.config import Config
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase


def _shared_topic(client: TestClient, headers: dict[str, str], label: str) -> int:
    resp = client.post("/topics", json={"category": "lang", "label": label}, headers=headers)
    assert resp.status_code == 200
    topic_id: int = resp.json()["id"]
    return topic_id


def _concept(client: TestClient, headers: dict[str, str], topic_id: int, label: str) -> int:
    resp = client.post("/concepts", json={"topic_id": topic_id, "label": label}, headers=headers)
    assert resp.status_code == 200
    concept_id: int = resp.json()["id"]
    return concept_id


def _new_list(client: TestClient, headers: dict[str, str], name: str) -> int:
    resp = client.post("/v1/lists", json={"name": name}, headers=headers)
    assert resp.status_code == 200
    list_id: int = resp.json()["id"]
    return list_id


def test_owner_gets_items_in_label_order_with_topic_label(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = bearer_for(db, "ana")
    py = _shared_topic(client, ana, "python")
    rust = _shared_topic(client, ana, "rust")
    args = _concept(client, ana, py, "args")
    loops = _concept(client, ana, py, "loops")
    ownership = _concept(client, ana, rust, "ownership")
    list_id = _new_list(client, ana, "mix")
    added = client.post(
        f"/v1/lists/{list_id}/concepts", json={"concept_ids": [loops, ownership, args]}, headers=ana
    )
    assert added.status_code == 200

    resp = client.get(f"/v1/lists/{list_id}/items", headers=ana)

    assert resp.status_code == 200
    assert resp.json() == {
        "items": [
            {"concept_id": args, "label": "args", "topic_label": "python"},
            {"concept_id": loops, "label": "loops", "topic_label": "python"},
            {"concept_id": ownership, "label": "ownership", "topic_label": "rust"},
        ]
    }


def test_ignored_and_invisible_concepts_are_left_out_of_items(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = bearer_for(db, "ana")
    ben = bearer_for(db, "ben")
    py = _shared_topic(client, ana, "python")
    args = _concept(client, ana, py, "args")
    hidden = _concept(client, ana, py, "hidden")
    mine = _concept(client, ana, py, "mine")
    # Ben creates `secret` under the shared topic, so it is his private concept; ana cannot add it via API.
    secret = _concept(client, ben, py, "secret")
    list_id = _new_list(client, ana, "mix")
    client.post(
        f"/v1/lists/{list_id}/concepts", json={"concept_ids": [args, hidden, mine]}, headers=ana
    )
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO concept_list_item (list_id, concept_id) VALUES (%s, %s)", (list_id, secret)
        )
    ignored = client.put(f"/concepts/{hidden}/ignore", headers=ana)
    assert ignored.status_code == 204

    resp = client.get(f"/v1/lists/{list_id}/items", headers=ana)

    assert resp.status_code == 200
    assert resp.json() == {
        "items": [
            {"concept_id": args, "label": "args", "topic_label": "python"},
            {"concept_id": mine, "label": "mine", "topic_label": "python"},
        ]
    }


def test_empty_list_gives_no_items(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana = bearer_for(db, "ana")
    list_id = _new_list(client, ana, "empty")

    resp = client.get(f"/v1/lists/{list_id}/items", headers=ana)

    assert resp.status_code == 200
    assert resp.json() == {"items": []}


def test_other_user_gets_404_for_a_list_they_do_not_own(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = bearer_for(db, "ana")
    ben = bearer_for(db, "ben")
    py = _shared_topic(client, ana, "python")
    args = _concept(client, ana, py, "args")
    list_id = _new_list(client, ana, "mine")
    client.post(f"/v1/lists/{list_id}/concepts", json={"concept_ids": [args]}, headers=ana)

    resp = client.get(f"/v1/lists/{list_id}/items", headers=ben)

    assert resp.status_code == 404
    assert resp.json() == {"detail": "list not found"}


def test_unknown_list_id_gives_404(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana = bearer_for(db, "ana")

    resp = client.get("/v1/lists/999999999/items", headers=ana)

    assert resp.status_code == 404


def test_no_token_gives_401(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana = bearer_for(db, "ana")
    list_id = _new_list(client, ana, "mine")

    resp = client.get(f"/v1/lists/{list_id}/items")

    assert resp.status_code == 401
