"""API track source reads: POST queues a `track.source_read` job; size cap, blank body, ownership, token and feature
gate; against a real migrated Postgres."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from fastapi.testclient import TestClient
from kata_core.api.routes.track_source_reads import SOURCE_READ_MAX_CHARS
from kata_core.config import Config
from kata_core.planning.job_kinds import SOURCE_READ_KIND
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock
PAGE = "ec2 vpc iam: the basics of the cloud"


def _token_for(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    """Create user `name`, sign in the user, return the bearer header for it."""
    return bearer_for(db, name)


def _with_section(client: TestClient, cfg: Config, section: str, **values: Any) -> None:
    """Replace keys of one config section on the app for the rest of the test."""
    client.app.state.cfg = Config(
        sections={**cfg.sections, section: {**cfg.sections[section], **values}}
    )


def _track(client: TestClient, headers: dict[str, str]) -> int:
    resp = client.post(
        "/v1/tracks", json={"name": "py", "deadline": "2030-01-01", "items": []}, headers=headers
    )
    assert resp.status_code == 201, resp.text
    track_id: int = resp.json()["id"]
    return track_id


def _read(client: TestClient, headers: dict[str, str], track_id: int, body: str) -> Any:
    return client.post(f"/v1/tracks/{track_id}/source-reads", json={"body": body}, headers=headers)


def _job_rows(db: ScratchDatabase) -> list[tuple[str, dict[str, Any]]]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT kind, payload::text FROM jobs WHERE kind = %s ORDER BY id", (SOURCE_READ_KIND,)
        ).fetchall()
    return [(kind, json.loads(payload)) for kind, payload in rows]


def test_accepted_read_is_202_with_a_queued_job_of_the_kind(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    track_id = _track(client, headers)

    resp = _read(client, headers, track_id, PAGE)

    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]
    assert isinstance(job_id, int)
    assert _job_rows(db) == [(SOURCE_READ_KIND, {"track_id": track_id, "body": PAGE})]
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row is not None


def test_body_at_the_cap_is_accepted_and_one_over_is_413(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    track_id = _track(client, headers)

    at_cap = _read(client, headers, track_id, "a" * SOURCE_READ_MAX_CHARS)
    over_cap = _read(client, headers, track_id, "a" * (SOURCE_READ_MAX_CHARS + 1))

    assert at_cap.status_code == 202, at_cap.text
    assert over_cap.status_code == 413, over_cap.text
    assert len(_job_rows(db)) == 1


def test_empty_and_whitespace_bodies_are_422_and_queue_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    track_id = _track(client, headers)

    for body in ("", "   \n\t  "):
        resp = _read(client, headers, track_id, body)
        assert resp.status_code == 422, resp.text

    assert _job_rows(db) == []


def test_another_users_track_and_a_missing_track_are_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    bob = _token_for(client, db, cfg, "bob")
    ana_track = _track(client, ana)

    for track_id in (ana_track, 999_999_999):
        resp = _read(client, bob, track_id, PAGE)
        assert resp.status_code == 404, resp.text
        assert resp.json() == {"detail": "track not found"}

    assert _job_rows(db) == []


def test_no_token_is_401(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _token_for(client, db, cfg, "ana")
    track_id = _track(client, headers)

    resp = client.post(f"/v1/tracks/{track_id}/source-reads", json={"body": PAGE})

    assert resp.status_code == 401
    assert _job_rows(db) == []


def test_feature_off_is_404(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _token_for(client, db, cfg, "ana")
    track_id = _track(client, headers)
    _with_section(client, cfg, "planning", enabled=False)

    resp = _read(client, headers, track_id, PAGE)

    assert resp.status_code == 404
    assert resp.json() == {"detail": "feature disabled: planning"}
    assert _job_rows(db) == []
