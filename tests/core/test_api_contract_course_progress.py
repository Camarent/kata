"""Course progress GET and PUT: full JSON and ETag, pinned before the response models are typed.

Against a real migrated Postgres. Each reply is compared whole: no key is left unchecked.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.routes.course_progress import (
    ProgressGetOut,
    ProgressPutOut,
    ProgressRevisionConflictOut,
)
from kata_core.config import Config
from kata_core.storage.concepts import create_concept
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.trainer.store import add_item_map, create_course, set_status
from pydantic import ConfigDict
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

# Nested keys the router never reads, and nulls: the stored doc must come back byte-for-byte equal.
DOC: dict[str, Any] = {
    "resetAt": None,
    "exported_by": "dojo-test",
    "items": {
        "i1": {"ok": 1, "bad": 0, "stage": 0, "note": None, "meta": {"src": "x", "tags": None}},
    },
}
NEWER: dict[str, Any] = {"items": {"i1": {"ok": 2, "bad": 0, "stage": 1}}}


class StrictGet(ProgressGetOut):
    """Test-only copy of the GET 200 model: any extra key fails."""

    model_config = ConfigDict(extra="forbid")


class StrictPut(ProgressPutOut):
    """Test-only copy of the PUT 200 model: any extra key fails."""

    model_config = ConfigDict(extra="forbid")


class StrictConflict(ProgressRevisionConflictOut):
    """Test-only copy of the PUT 412 model: any extra key fails."""

    model_config = ConfigDict(extra="forbid")


@pytest.fixture
def db(shared_db: ScratchDatabase) -> ScratchDatabase:
    """The module's shared database, emptied by shared_db."""
    return shared_db


def _course(db: ScratchDatabase, user: int, status: str) -> int:
    """Create a course of `user` with one mapped item, set to `status`; return its id."""
    with db.connect() as conn:
        category = ensure_category(conn, "progress-contract")
        topic = ensure_topic(conn, category, f"topic-{user}-{status}", owner_user_id=None)
        concept = create_concept(conn, topic, f"concept-{user}-{status}", None)
        course = create_course(conn, user, "course", [concept])
        add_item_map(conn, user, course.id, {"i1": concept})
        set_status(conn, user, course.id, status)
    return course.id


def _owner(client: TestClient, db: ScratchDatabase, name: str) -> tuple[dict[str, str], str]:
    """Create user `name` with a ready course; return (bearer headers, progress url)."""
    headers = bearer_for(db, name)
    user: int = client.get("/auth/me", headers=headers).json()["user_id"]
    return headers, f"/v1/courses/{_course(db, user, 'ready')}/progress"


def _put(client: TestClient, url: str, headers: dict[str, str], if_match: str, doc: Any) -> Any:
    return client.put(url, json=doc, headers={**headers, "If-Match": if_match})


def test_get_before_any_save_is_null_doc_with_revision_zero(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers, url = _owner(client, db, "ana")
    resp = client.get(url, headers=headers)
    assert resp.status_code == 200
    assert resp.json() == {"revision": 0, "doc": None}
    assert "doc" in resp.json()
    assert StrictGet.model_validate(resp.json()).doc is None
    assert resp.headers["ETag"] == '"0"'


def test_get_after_save_returns_doc_with_nested_unknown_keys_and_nulls(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers, url = _owner(client, db, "ana")
    assert _put(client, url, headers, '"0"', DOC).status_code == 200
    resp = client.get(url, headers=headers)
    assert resp.status_code == 200
    assert resp.json() == {"revision": 1, "doc": DOC}
    assert StrictGet.model_validate(resp.json()).doc == DOC
    assert resp.headers["ETag"] == '"1"'


def test_put_200_reply_is_revision_evidence_and_skipped_items_with_etag(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers, url = _owner(client, db, "ana")
    resp = _put(client, url, headers, '"0"', DOC)
    assert resp.status_code == 200
    assert resp.json() == {"revision": 1, "evidence_written": 1, "skipped_items": 0}
    assert StrictPut.model_validate(resp.json()).revision == 1
    assert resp.headers["ETag"] == '"1"'


def test_put_412_reply_is_current_revision_and_doc_with_etag(
    client: TestClient, db: ScratchDatabase
) -> None:
    headers, url = _owner(client, db, "ana")
    assert _put(client, url, headers, '"0"', DOC).status_code == 200
    resp = _put(client, url, headers, '"0"', NEWER)
    assert resp.status_code == 412
    assert resp.json() == {"revision": 1, "doc": DOC}
    assert StrictConflict.model_validate(resp.json()).doc == DOC
    assert resp.headers["ETag"] == '"1"'


def test_get_and_put_schemas_are_refs_to_their_models(cfg: Config) -> None:
    spec = create_app(cfg).openapi()
    path = spec["paths"]["/v1/courses/{course_id}/progress"]
    expected = {
        ("get", "200"): "ProgressGetOut",
        ("put", "200"): "ProgressPutOut",
        ("put", "412"): "ProgressRevisionConflictOut",
    }
    for (method, status), model in expected.items():
        schema = path[method]["responses"][status]["content"]["application/json"]["schema"]
        assert schema == {"$ref": f"#/components/schemas/{model}"}
