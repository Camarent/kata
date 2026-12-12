"""API undo of a concept merge, against a real migrated Postgres."""

from __future__ import annotations

from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.storage.concept_merges import record_merge
from support.oidc import bearer_and_user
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


def _merge_of_two_concepts(
    client: TestClient, db: ScratchDatabase, headers: dict[str, str], user_id: int
) -> int:
    """Create two concepts in one topic for `user_id` and merge them. Return the merge id."""
    topic_id = _shared_topic(client, headers, "python")
    canonical_id = _concept(client, headers, topic_id, "closures")
    merged_id = _concept(client, headers, topic_id, "lexical closures")
    with db.connect() as conn:
        merge_id = record_merge(conn, user_id, canonical_id, merged_id, 0.9)
    return merge_id


def test_undo_own_merge_is_204(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    merge_id = _merge_of_two_concepts(client, db, ana, ana_id)
    resp = client.post(f"/concepts/merges/{merge_id}/undo", headers=ana)
    assert resp.status_code == 204


def test_undo_repeat_is_204(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    merge_id = _merge_of_two_concepts(client, db, ana, ana_id)
    assert client.post(f"/concepts/merges/{merge_id}/undo", headers=ana).status_code == 204
    assert client.post(f"/concepts/merges/{merge_id}/undo", headers=ana).status_code == 204


def test_undo_other_users_merge_is_404_and_leaves_it_active(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    _, ben = bearer_and_user(db, "ben")
    merge_id = _merge_of_two_concepts(client, db, ana, ana_id)
    assert client.post(f"/concepts/merges/{merge_id}/undo", headers=ben).status_code == 404
    with db.connect() as conn:
        row = conn.execute(
            "SELECT undone_at FROM concept_merges WHERE id = %s", (merge_id,)
        ).fetchone()
    assert row is not None and row[0] is None


def test_undo_missing_merge_is_404(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    _, ana = bearer_and_user(db, "ana")
    assert client.post("/concepts/merges/999999/undo", headers=ana).status_code == 404


def test_undo_unauthenticated_is_rejected_like_sibling_route(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    merge_id = _merge_of_two_concepts(client, db, ana, ana_id)
    sibling = client.get("/concepts/ignored")
    undo = client.post(f"/concepts/merges/{merge_id}/undo")
    assert sibling.status_code in (401, 403)
    assert undo.status_code == sibling.status_code
