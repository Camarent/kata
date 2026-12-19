"""Study goals API: create and list, archive keeps the row, import from a track matches without creating
concepts, foreign tracks and goals answer 404, and the user id comes from the token only."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient
from kata_core.graph.normalise import norm
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

GOALS = "/v1/study/goals"
TRACKS = "/v1/tracks"


def _concept(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO kg_concepts (name, norm_name) VALUES (%s, %s) RETURNING id",
            (name, norm(name)),
        ).fetchone()
        assert row is not None
        return int(row[0])


def _count(db: ScratchDatabase, sql: str, params: tuple[Any, ...] = ()) -> int:
    with db.connect() as conn:
        row = conn.execute(sql, params).fetchone()
        assert row is not None
        return int(row[0])


def _track(client: TestClient, headers: dict[str, str], labels: list[str]) -> int:
    items = [{"label": label, "minutes": 10} for label in labels]
    response = client.post(
        TRACKS, json={"name": "py", "deadline": "2030-01-01", "items": items}, headers=headers
    )
    assert response.status_code == 201, response.text
    track_id: int = response.json()["id"]
    return track_id


def _goal(
    client: TestClient, headers: dict[str, str], text: str, track_id: int | None = None
) -> int:
    response = client.post(GOALS, json={"text": text, "track_id": track_id}, headers=headers)
    assert response.status_code == 201, response.text
    goal_id: int = response.json()["id"]
    return goal_id


def test_create_then_list_shows_the_goal(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    goal_id = _goal(client, headers, "Pass the cell biology exam")
    listed = client.get(GOALS, headers=headers).json()
    assert [(g["id"], g["text"], g["concept_ids"]) for g in listed] == [
        (goal_id, "Pass the cell biology exam", [])
    ]


def test_archive_hides_goal_from_default_list_and_keeps_the_row(
    client: TestClient, db: ScratchDatabase
) -> None:
    user_id, headers = bearer_and_user(db, "alice")
    goal_id = _goal(client, headers, "Old goal")
    archived = client.post(f"{GOALS}/{goal_id}/archive", headers=headers)
    assert archived.status_code == 200
    assert archived.json()["archived_at"] is not None
    assert client.get(GOALS, headers=headers).json() == []
    listed_all = client.get(GOALS, params={"include_archived": True}, headers=headers).json()
    assert [g["id"] for g in listed_all] == [goal_id]
    rows = _count(
        db, "SELECT count(*) FROM study_goals WHERE id = %s AND user_id = %s", (goal_id, user_id)
    )
    assert rows == 1


def test_import_matches_known_labels_and_creates_no_concept(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "alice")
    cell_id = _concept(db, "Cell")
    track_id = _track(client, headers, ["Cell", "Mitosis"])
    goal_id = _goal(client, headers, "Biology", track_id)
    concepts_before = _count(db, "SELECT count(*) FROM kg_concepts")
    response = client.post(f"{GOALS}/{goal_id}/import", headers=headers)
    assert response.status_code == 200
    assert response.json() == {"matched": 1, "unmatched": 1}
    assert _count(db, "SELECT count(*) FROM kg_concepts") == concepts_before
    linked = _count(
        db,
        "SELECT count(*) FROM study_goal_concepts WHERE goal_id = %s AND concept_id = %s",
        (goal_id, cell_id),
    )
    assert linked == 1
    listed = client.get(GOALS, headers=headers).json()
    assert listed[0]["concept_ids"] == [cell_id]


def test_import_without_track_answers_422(client: TestClient, db: ScratchDatabase) -> None:
    _, headers = bearer_and_user(db, "alice")
    goal_id = _goal(client, headers, "No track")
    response = client.post(f"{GOALS}/{goal_id}/import", headers=headers)
    assert response.status_code == 422


def test_goal_on_another_users_track_answers_404(client: TestClient, db: ScratchDatabase) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    track_a = _track(client, headers_a, ["Cell"])
    response = client.post(GOALS, json={"text": "Steal", "track_id": track_a}, headers=headers_b)
    assert response.status_code == 404
    assert _count(db, "SELECT count(*) FROM study_goals") == 0


def test_user_b_never_sees_or_touches_user_a_goals(client: TestClient, db: ScratchDatabase) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    track_a = _track(client, headers_a, ["Cell"])
    goal_a = _goal(client, headers_a, "Alice only", track_a)
    assert client.get(GOALS, headers=headers_b).json() == []
    assert client.post(f"{GOALS}/{goal_a}/archive", headers=headers_b).status_code == 404
    assert client.post(f"{GOALS}/{goal_a}/import", headers=headers_b).status_code == 404
    still_open = client.get(GOALS, headers=headers_a).json()
    assert [g["id"] for g in still_open] == [goal_a]


def test_body_user_id_is_ignored(client: TestClient, db: ScratchDatabase) -> None:
    user_a, headers_a = bearer_and_user(db, "alice")
    user_b, headers_b = bearer_and_user(db, "bob")
    response = client.post(GOALS, json={"text": "Mine", "user_id": user_b}, headers=headers_a)
    assert response.status_code == 201
    owner = _count(
        db,
        "SELECT count(*) FROM study_goals WHERE id = %s AND user_id = %s",
        (response.json()["id"], user_a),
    )
    assert owner == 1
    assert client.get(GOALS, headers=headers_b).json() == []
