"""API job routes: enqueue, lease, report, fail, status, against a real migrated Postgres."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_registry, get_validator, require_feature
from kata_core.config import Config
from kata_core.jobs.queue import cancel, enqueue
from kata_core.jobs.runner import Registry
from kata_core.storage.marks import set_mark
from psycopg.types.json import Jsonb
from support.oidc import FakeOidcValidator, bearer_for
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock


def _user_token(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    """Create user `name`, sign in the user for them and return the bearer headers."""
    return bearer_for(db, name)


def _user_id(client: TestClient, headers: dict[str, str]) -> int:
    uid: int = client.get("/auth/me", headers=headers).json()["user_id"]
    return uid


def _enqueue(client: TestClient, headers: dict[str, str], payload: str) -> int:
    resp = client.post("/jobs", json={"payload": payload}, headers=headers)
    assert resp.status_code == 200
    job_id: int = resp.json()["id"]
    return job_id


def _result(client: TestClient, headers: dict[str, str], job_id: int) -> int:
    resp = client.post(
        f"/jobs/{job_id}/result",
        json={"category": "Programming", "topic": "Python"},
        headers=headers,
    )
    return resp.status_code


def test_repeat_scan_graph_payload_reuses_the_job_until_it_fails(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    """An unchanged page part queues no second graph job; a failed one, another user or new text does."""
    ana = _user_token(client, db, cfg, "ana")
    bob = _user_token(client, db, cfg, "bob")

    def queue(headers: dict[str, str], payload: str, kind: str = "scan.graph") -> int:
        resp = client.post("/jobs", json={"payload": payload, "kind": kind}, headers=headers)
        assert resp.status_code == 200
        job_id: int = resp.json()["id"]
        return job_id

    first = queue(ana, "page one")
    assert queue(ana, "page one") == first
    assert queue(ana, "page one, edited") != first
    assert queue(bob, "page one") != first
    assert queue(ana, "page one", kind="tag") != queue(ana, "page one", kind="tag")
    with db.connect() as conn:
        conn.execute("UPDATE jobs SET status = 'done' WHERE id = %s", (first,))
    assert queue(ana, "page one") == first
    with db.connect() as conn:
        conn.execute("UPDATE jobs SET status = 'failed' WHERE id = %s", (first,))
    assert queue(ana, "page one") != first


def test_rescan_of_a_done_graph_job_with_a_cancelled_match_job_queues_a_fresh_one(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    """Stop cancels the match jobs a graph job queued; a rescan of the same page must queue them again."""
    ana = _user_token(client, db, cfg, "ana")
    uid = _user_id(client, ana)

    def queue(headers: dict[str, str], payload: str) -> int:
        resp = client.post(
            "/jobs", json={"payload": payload, "kind": "scan.graph"}, headers=headers
        )
        assert resp.status_code == 200
        job_id: int = resp.json()["id"]
        return job_id

    first = queue(ana, "page one")
    with db.connect() as conn:
        match_id = enqueue(conn, uid, "{}", kind="scan.match")
        assert cancel(conn, match_id, uid)
        conn.execute(
            "UPDATE jobs SET status = 'done', output = %s WHERE id = %s",
            (Jsonb({"match_job_ids": [match_id]}), first),
        )
    assert queue(ana, "page one") != first


def test_enqueue_claim_result_then_status_shows_unknown(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")

    claimed = client.get("/jobs/next", headers=headers)
    assert claimed.status_code == 200
    body = claimed.json()
    assert (body["id"], body["payload"], body["kind"]) == (job_id, "tag this", "tag")
    assert body["lease_expires_at"] is not None

    assert _result(client, headers, job_id) == 204

    status = client.get(f"/jobs/{job_id}", headers=headers)
    assert status.status_code == 200
    body = status.json()
    assert body["status"] == "done"
    assert body["topic"] is not None
    assert body["topic"]["category"] == "Programming"
    assert body["topic"]["label"] == "Python"
    assert body["known"] is False


def test_status_shows_known_after_mark(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    client.get("/jobs/next", headers=headers)
    assert _result(client, headers, job_id) == 204
    topic_id = client.get(f"/jobs/{job_id}", headers=headers).json()["topic"]["id"]

    with db.connect() as conn:
        set_mark(conn, _user_id(client, headers), topic_id, "known")

    body = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert body["known"] is True


def test_cancel_queued_job_answers_204_and_status_shows_cancelled(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")

    assert client.post(f"/jobs/{job_id}/cancel", headers=headers).status_code == 204

    body = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert body["status"] == "failed"
    assert body["output"] == {"error": "cancelled"}


def test_cancel_leased_job_answers_204_and_worker_result_is_refused(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    assert client.get("/jobs/next", headers=headers).status_code == 200

    assert client.post(f"/jobs/{job_id}/cancel", headers=headers).status_code == 204
    assert _result(client, headers, job_id) == 404


def test_cancel_done_job_answers_204_and_changes_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    client.get("/jobs/next", headers=headers)
    assert _result(client, headers, job_id) == 204

    assert client.post(f"/jobs/{job_id}/cancel", headers=headers).status_code == 204

    body = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert body["status"] == "done"
    assert body["topic"] is not None


def test_cancel_other_users_or_missing_job_answers_404_and_leaves_it(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _user_token(client, db, cfg, "ana")
    bob = _user_token(client, db, cfg, "bob")
    job_id = _enqueue(client, ana, "tag this")

    assert client.post(f"/jobs/{job_id}/cancel", headers=bob).status_code == 404
    assert client.post("/jobs/999999999/cancel", headers=ana).status_code == 404

    body = client.get(f"/jobs/{job_id}", headers=ana).json()
    assert body["status"] == "queued"
    assert body["output"] is None


def test_cancelled_job_is_not_claimed_and_late_output_answers_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    assert client.post(f"/jobs/{job_id}/cancel", headers=headers).status_code == 204

    assert client.get("/jobs/next", headers=headers).status_code == 204
    late = client.post(f"/jobs/{job_id}/output", json={"output": {"x": 1}}, headers=headers)
    assert late.status_code == 404

    body = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert body["status"] == "failed"
    assert body["output"] == {"error": "cancelled"}


def test_queued_job_has_no_topic(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    body = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert body == {"status": "queued", "topic": None, "known": None, "output": None}


def test_local_kind_is_queued_with_no_token_set(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    assert client.get(f"/jobs/{job_id}", headers=headers).json()["status"] == "queued"


def test_cloud_only_kind_is_queued_without_a_token(
    db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A kind whose class is cloud-only, with no token set, is queued: create_job never refuses it."""
    sections = {name: dict(values) for name, values in cfg.sections.items()}
    sections["model_chains"]["summary"] = ["low"]  # page.summary maps to class summary
    app = create_app(Config(sections=sections))

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    headers = bearer_for(db, "ana")
    with TestClient(app) as http:
        resp = http.post(
            "/jobs", json={"payload": "summarise this", "kind": "page.summary"}, headers=headers
        )
        assert resp.status_code == 200, resp.text
        job_id = resp.json()["id"]
        assert http.get(f"/jobs/{job_id}", headers=headers).json()["status"] == "queued"


def test_other_user_cannot_read_or_complete_job(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    alice = _user_token(client, db, cfg, "alice")
    bob = _user_token(client, db, cfg, "bob")
    job_id = _enqueue(client, alice, "alice's job")
    client.get("/jobs/next", headers=alice)

    assert client.get(f"/jobs/{job_id}", headers=bob).status_code == 404
    assert _result(client, bob, job_id) == 404
    assert client.post(f"/jobs/{job_id}/fail", headers=bob).status_code == 404

    # Alice's lease is untouched by Bob's attempts.
    assert client.get(f"/jobs/{job_id}", headers=alice).json()["status"] == "leased"


def test_empty_queue_is_204(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _user_token(client, db, cfg, "ana")
    resp = client.get("/jobs/next", headers=headers)
    assert resp.status_code == 204
    assert resp.content == b""


def test_result_without_lease_is_404(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    assert _result(client, headers, job_id) == 404


def test_result_without_lease_leaves_no_topic(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    assert _result(client, headers, job_id) == 404

    with db.connect() as conn:
        row = conn.execute(
            "SELECT count(*) FROM topics t JOIN categories c ON c.id = t.category_id "
            "WHERE c.name = %s AND t.label = %s",
            ("Programming", "Python"),
        ).fetchone()
    assert row is not None
    assert row[0] == 0


def test_result_without_lease_rolls_back_even_when_dependency_commits(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    """The 404 path must undo its own topic insert: this get_conn commits on every exit, error or not."""

    def _committing_conn() -> Iterator[psycopg.Connection[Any]]:
        conn = db.connect()
        try:
            yield conn
        finally:
            conn.commit()
            conn.close()

    client.app.dependency_overrides[get_conn] = _committing_conn
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    assert _result(client, headers, job_id) == 404

    with db.connect() as conn:
        row = conn.execute(
            "SELECT count(*) FROM topics t JOIN categories c ON c.id = t.category_id "
            "WHERE c.name = %s AND t.label = %s",
            ("Programming", "Python"),
        ).fetchone()
    assert row is not None
    assert row[0] == 0


def test_fail_marks_leased_job_failed(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    client.get("/jobs/next", headers=headers)
    assert client.post(f"/jobs/{job_id}/fail", headers=headers).status_code == 204
    assert client.get(f"/jobs/{job_id}", headers=headers).json()["status"] == "failed"


def test_fail_with_stale_lease_is_404_and_current_lease_works(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    stale = client.get("/jobs/next", headers=headers).json()["lease_expires_at"]
    with db.connect() as conn:
        conn.execute(
            "UPDATE jobs SET lease_expires_at = now() - interval '1 hour' WHERE id = %s", (job_id,)
        )
    current = client.get("/jobs/next", headers=headers).json()["lease_expires_at"]
    assert current != stale

    late = client.post(f"/jobs/{job_id}/fail", params={"lease_expires_at": stale}, headers=headers)
    assert late.status_code == 404
    assert client.get(f"/jobs/{job_id}", headers=headers).json()["status"] == "leased"
    ok = client.post(f"/jobs/{job_id}/fail", params={"lease_expires_at": current}, headers=headers)
    assert ok.status_code == 204


def test_renew_own_leased_job_answers_200_with_a_later_lease(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    claimed = client.get("/jobs/next", headers=headers).json()["lease_expires_at"]

    renewed = client.post(
        f"/jobs/{job_id}/lease", params={"lease_expires_at": claimed}, headers=headers
    )
    assert renewed.status_code == 200
    assert datetime.fromisoformat(renewed.json()["lease_expires_at"]) > datetime.fromisoformat(
        claimed
    )


def test_renew_with_stale_lease_is_404_and_current_lease_renews(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    stale = client.get("/jobs/next", headers=headers).json()["lease_expires_at"]
    with db.connect() as conn:
        conn.execute(
            "UPDATE jobs SET lease_expires_at = now() - interval '1 hour' WHERE id = %s", (job_id,)
        )
    current = client.get("/jobs/next", headers=headers).json()["lease_expires_at"]
    assert current != stale

    late = client.post(f"/jobs/{job_id}/lease", params={"lease_expires_at": stale}, headers=headers)
    assert late.status_code == 404
    ok = client.post(f"/jobs/{job_id}/lease", params={"lease_expires_at": current}, headers=headers)
    assert ok.status_code == 200


def test_renew_by_another_user_is_404_and_leaves_the_lease(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _user_token(client, db, cfg, "ana")
    bob = _user_token(client, db, cfg, "bob")
    job_id = _enqueue(client, ana, "tag this")
    claimed = client.get("/jobs/next", headers=ana).json()["lease_expires_at"]

    foreign = client.post(
        f"/jobs/{job_id}/lease", params={"lease_expires_at": claimed}, headers=bob
    )
    assert foreign.status_code == 404
    assert client.get(f"/jobs/{job_id}", headers=ana).json()["status"] == "leased"


def test_fail_with_reason_code_stores_it_as_output(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    client.get("/jobs/next", headers=headers)
    resp = client.post(f"/jobs/{job_id}/fail", json={"error": "model_error"}, headers=headers)
    assert resp.status_code == 204
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["status"] == "failed"
    assert status["output"] == {"error": "model_error"}


def test_fail_with_unknown_reason_code_is_422_and_leaves_job_leased(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    client.get("/jobs/next", headers=headers)
    resp = client.post(f"/jobs/{job_id}/fail", json={"error": "nope"}, headers=headers)
    assert resp.status_code == 422
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["status"] == "leased"
    assert status["output"] is None


def test_fail_with_reason_code_on_unleased_job_is_404_and_stores_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    resp = client.post(f"/jobs/{job_id}/fail", json={"error": "model_error"}, headers=headers)
    assert resp.status_code == 404
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["status"] == "queued"
    assert status["output"] is None


def test_fail_parse_error_with_message_round_trips_through_status(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    client.get("/jobs/next", headers=headers)
    detail = [
        {"provider": "local", "outcome": "parse_error", "message": "Expecting value at line 1"}
    ]
    resp = client.post(
        f"/jobs/{job_id}/fail", json={"error": "parse_error", "detail": detail}, headers=headers
    )
    assert resp.status_code == 204
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["output"] == {"error": "parse_error", "detail": detail}


def test_fail_detail_message_over_120_chars_is_422_and_leaves_job_leased(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    client.get("/jobs/next", headers=headers)
    detail = [{"provider": "local", "outcome": "parse_error", "message": "x" * 121}]
    resp = client.post(
        f"/jobs/{job_id}/fail", json={"error": "parse_error", "detail": detail}, headers=headers
    )
    assert resp.status_code == 422
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["status"] == "leased"
    assert status["output"] is None


def test_fail_model_error_detail_stores_no_message_key(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    client.get("/jobs/next", headers=headers)
    detail = [{"provider": "local", "outcome": "model_error"}]
    resp = client.post(
        f"/jobs/{job_id}/fail", json={"error": "model_error", "detail": detail}, headers=headers
    )
    assert resp.status_code == 204
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["output"] == {"error": "model_error", "detail": detail}
    assert "message" not in status["output"]["detail"][0]


def test_expired_lease_is_reclaimed(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    first = client.get("/jobs/next", headers=headers)
    assert first.json()["id"] == job_id

    # Still leased: nothing else to claim.
    assert client.get("/jobs/next", headers=headers).status_code == 204

    with db.connect() as conn:
        conn.execute(
            "UPDATE jobs SET lease_expires_at = now() - interval '1 hour' WHERE id = %s",
            (job_id,),
        )

    again = client.get("/jobs/next", headers=headers)
    assert again.status_code == 200
    assert again.json()["id"] == job_id
    with db.connect() as conn:
        row = conn.execute("SELECT attempts FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row is not None
    attempts: Any = row[0]
    assert attempts == 2


def _enqueue_kind(db: ScratchDatabase, user_id: int, kind: str) -> int:
    with db.connect() as conn:
        return enqueue(conn, user_id, "payload", kind)


def _record_hook(client: TestClient, kind: str) -> list[tuple[int, dict[str, Any]]]:
    """Register one output hook for `kind` on the app; return the list it appends to."""
    calls: list[tuple[int, dict[str, Any]]] = []

    def _hook(conn: psycopg.Connection[Any], job: Any, output: dict[str, Any]) -> None:
        calls.append((job.id, output))

    client.app.dependency_overrides[get_registry] = lambda: Registry(output_hooks={kind: _hook})
    return calls


def test_next_takes_kind_filter(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue_kind(db, _user_id(client, headers), "course.generate")
    assert client.get("/jobs/next", headers=headers).status_code == 204  # no kind: tag only
    resp = client.get("/jobs/next", params={"kind": ["tag", "course.generate"]}, headers=headers)
    assert resp.status_code == 200
    assert resp.json()["id"] == job_id


def test_next_returns_job_kind(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _user_token(client, db, cfg, "ana")
    user_id = _user_id(client, headers)
    _enqueue_kind(db, user_id, "reader.extract")
    resp = client.get("/jobs/next", params={"kind": "reader.extract"}, headers=headers)
    assert resp.status_code == 200
    assert resp.json()["kind"] == "reader.extract"
    tag_id = _enqueue(client, headers, "tag this")
    resp = client.get("/jobs/next", headers=headers)
    assert resp.status_code == 200
    assert resp.json()["id"] == tag_id
    assert resp.json()["kind"] == "tag"


def test_claim_and_next_carry_the_job_owner_user_id(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    user_id = _user_id(client, headers)
    _enqueue(client, headers, "tag this")
    resp = client.get("/jobs/next", headers=headers)
    assert resp.status_code == 200
    assert resp.json()["user_id"] == user_id
    _enqueue_kind(db, user_id, "reader.extract")
    resp = client.get("/jobs/next", params={"kind": "reader.extract"}, headers=headers)
    assert resp.status_code == 200
    assert resp.json()["user_id"] == user_id


def test_output_stores_and_runs_hook(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    calls = _record_hook(client, "course.generate")
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue_kind(db, _user_id(client, headers), "course.generate")
    assert (
        client.get("/jobs/next", params={"kind": "course.generate"}, headers=headers).status_code
        == 200
    )
    resp = client.post(f"/jobs/{job_id}/output", json={"output": {"ok": True}}, headers=headers)
    assert resp.status_code == 204
    assert calls == [(job_id, {"ok": True})]
    with db.connect() as conn:
        row = conn.execute("SELECT output, status FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row is not None
    assert row[0] == {"ok": True}
    assert row[1] == "done"


def test_output_without_lease_is_404_and_runs_no_hook(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    calls = _record_hook(client, "course.generate")
    ana = _user_token(client, db, cfg, "ana")
    bob = _user_token(client, db, cfg, "bob")
    job_id = _enqueue_kind(db, _user_id(client, ana), "course.generate")
    body = {"output": {"ok": True}}
    assert (
        client.post(f"/jobs/{job_id}/output", json=body, headers=ana).status_code == 404
    )  # queued
    assert (
        client.get("/jobs/next", params={"kind": "course.generate"}, headers=ana).status_code == 200
    )
    assert client.post(f"/jobs/{job_id}/output", json=body, headers=bob).status_code == 404
    assert calls == []
    with db.connect() as conn:
        row = conn.execute("SELECT output FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row is not None
    assert row[0] is None


def test_output_above_cap_is_413(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    calls = _record_hook(client, "course.generate")
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue_kind(db, _user_id(client, headers), "course.generate")
    assert (
        client.get("/jobs/next", params={"kind": "course.generate"}, headers=headers).status_code
        == 200
    )
    cap = int(cfg.get("jobs", "max_output_bytes"))
    resp = client.post(f"/jobs/{job_id}/output", json={"output": {"t": "x" * cap}}, headers=headers)
    assert resp.status_code == 413
    assert calls == []


def test_output_without_hook_is_422_and_fails_the_job_with_parse_error(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    client.app.dependency_overrides[get_registry] = lambda: Registry()
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue(client, headers, "tag this")
    assert client.get("/jobs/next", headers=headers).status_code == 200
    resp = client.post(f"/jobs/{job_id}/output", json={"output": {"ok": 1}}, headers=headers)
    assert resp.status_code == 422
    with db.connect() as conn:
        row = conn.execute("SELECT status, output FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row == ("failed", {"error": "parse_error"})
    assert client.get("/jobs/next", headers=headers).status_code == 204


def test_scan_match_output_is_204_and_the_job_is_done(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue_kind(db, _user_id(client, headers), "scan.match")
    assert (
        client.get("/jobs/next", params={"kind": "scan.match"}, headers=headers).status_code == 200
    )
    body = {
        "concept_id": 7,
        "candidates": [3],
        "counts": {"applied": 1},
        "prompt_version": "scan-match-1",
    }
    resp = client.post(f"/jobs/{job_id}/output", json={"output": body}, headers=headers)
    assert resp.status_code == 204
    with db.connect() as conn:
        row = conn.execute("SELECT status, output FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row == ("done", body)


def test_scan_match_output_of_wrong_shape_is_422_and_fails_the_job(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue_kind(db, _user_id(client, headers), "scan.match")
    assert (
        client.get("/jobs/next", params={"kind": "scan.match"}, headers=headers).status_code == 200
    )
    resp = client.post(
        f"/jobs/{job_id}/output", json={"output": {"concept_id": 7}}, headers=headers
    )
    assert resp.status_code == 422
    with db.connect() as conn:
        row = conn.execute("SELECT status, output FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row == ("failed", {"error": "parse_error"})


def test_output_hook_rejecting_reply_is_422_and_fails_the_job(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    def _reject(conn: psycopg.Connection[Any], job: Any, output: dict[str, Any]) -> None:
        raise ValueError("reply rejected")

    client.app.dependency_overrides[get_registry] = lambda: Registry(
        output_hooks={"course.generate": _reject}
    )
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue_kind(db, _user_id(client, headers), "course.generate")
    assert (
        client.get("/jobs/next", params={"kind": "course.generate"}, headers=headers).status_code
        == 200
    )
    resp = client.post(f"/jobs/{job_id}/output", json={"output": {"ok": True}}, headers=headers)
    assert resp.status_code == 422
    assert resp.json()["detail"] == "reply rejected"
    with db.connect() as conn:
        row = conn.execute("SELECT status, output FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row == ("failed", {"error": "parse_error"})


def test_output_postgres_cannot_store_is_422_and_fails_the_job(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue_kind(db, _user_id(client, headers), "course.generate")
    assert (
        client.get("/jobs/next", params={"kind": "course.generate"}, headers=headers).status_code
        == 200
    )
    # A NUL in a string: Postgres refuses it in jsonb, so store_output raises psycopg.DataError.
    resp = client.post(
        f"/jobs/{job_id}/output", json={"output": {"x": "a\u0000b"}}, headers=headers
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == "output cannot be stored"
    with db.connect() as conn:
        row = conn.execute("SELECT status, output FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row == ("failed", {"error": "parse_error"})


def _feature_client(enabled: bool) -> TestClient:
    app = FastAPI()
    app.state.cfg = Config(sections={"trainer": {"enabled": enabled}})

    @app.get("/probe", dependencies=[Depends(require_feature("trainer"))])
    def _probe() -> dict[str, str]:
        return {"ok": "yes"}

    return TestClient(app)


def test_require_feature_on_passes() -> None:
    assert _feature_client(True).get("/probe").status_code == 200


def test_require_feature_off_is_404() -> None:
    resp = _feature_client(False).get("/probe")
    assert resp.status_code == 404
    assert resp.json() == {"detail": "feature disabled: trainer"}


def test_interactive_token_cannot_enqueue_worker_only_kinds(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    """Worker-only kinds (quiz.generate, study.ask, ...) answer 403 and queue nothing for a user."""
    headers = _user_token(client, db, cfg, "ana")
    for kind in ("quiz.generate", "course.publish", "course.unpublish", "study.ask"):
        resp = client.post("/jobs", json={"kind": kind, "payload": "{}"}, headers=headers)
        assert resp.status_code == 403, kind
    assert (
        client.get("/jobs/next", params={"kind": "quiz.generate"}, headers=headers).status_code
        == 204
    )


def test_output_hook_lookup_error_fails_job_at_once(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    """A course deleted mid-job raises LookupError in the hook: the job fails now, not at lease expiry."""

    def _gone(conn: psycopg.Connection[Any], job: Any, output: dict[str, Any]) -> None:
        raise LookupError("course gone")

    client.app.dependency_overrides[get_registry] = lambda: Registry(
        output_hooks={"course.generate": _gone}
    )
    headers = _user_token(client, db, cfg, "ana")
    job_id = _enqueue_kind(db, _user_id(client, headers), "course.generate")
    client.get("/jobs/next", params={"kind": "course.generate"}, headers=headers)
    resp = client.post(f"/jobs/{job_id}/output", json={"output": {"ok": True}}, headers=headers)
    assert resp.status_code == 422
    with db.connect() as conn:
        row = conn.execute("SELECT status FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row == ("failed",)
