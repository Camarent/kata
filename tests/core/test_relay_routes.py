"""Relay routes over HTTP, two users, against a real migrated Postgres.

The worker holds a machine token and the add-on an interactive user token; each side is refused on
the other side's routes.
"""

from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.config import Config
from support.oidc import bearer_and_user, worker_headers
from support.scratch_db import ScratchDatabase


def _queue(client: TestClient, worker: dict[str, str], user_id: int, request: str) -> int:
    resp = client.post(
        "/relay/calls", json={"user_id": user_id, "request": request}, headers=worker
    )
    assert resp.status_code == 200
    job_id: int = resp.json()["id"]
    return job_id


def _next(client: TestClient, headers: dict[str, str]) -> Any:
    return client.get("/relay/next", params={"target": "local", "format": 2}, headers=headers)


def test_next_carries_only_id_lease_and_request(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello model")

    resp = _next(client, ana)

    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {"id", "lease_expires_at", "request", "kind", "target", "route"}
    assert (body["id"], body["request"], body["kind"]) == (job_id, "hello model", "relay.chat")
    assert body["target"] == "local"
    assert body["lease_expires_at"] is not None
    assert not [key for key in body if "url" in key or "host" in key]


def test_answer_is_polled_by_the_worker_and_second_answer_is_409(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]
    url = f"/relay/{job_id}/result"

    first = client.post(
        url,
        json={"result": _result("local", "hi")},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    second = client.post(
        url,
        json={"result": _result("local", "again")},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert first.status_code == 204
    assert second.status_code == 409
    assert status.json() == {
        "status": "done",
        "output": {"v": 2, "engine": "local", "text": "hi", "usage": None},
    }


def test_failure_stores_the_fixed_reason_code(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]

    resp = client.post(
        f"/relay/{job_id}/fail",
        json={"reason": "timeout"},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 204
    assert status.json() == {"status": "failed", "output": {"reason": "timeout"}}


def test_failure_stores_the_model_rejected_reason_code(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]

    resp = client.post(
        f"/relay/{job_id}/fail",
        json={"reason": "model_rejected"},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 204
    assert status.json() == {"status": "failed", "output": {"reason": "model_rejected"}}


def test_failure_with_an_unknown_reason_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]

    resp = client.post(
        f"/relay/{job_id}/fail",
        json={"reason": "http://internal.example"},
        headers=ana,
        params={"lease_expires_at": lease},
    )

    assert resp.status_code == 422


def test_each_user_sees_only_their_own_calls(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    _, bob = bearer_and_user(db, "bob")
    _queue(client, worker_headers(cfg), ana_id, "ana's question")

    assert _next(client, bob).status_code == 204


def test_machine_token_is_refused_on_user_routes(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    worker = worker_headers(cfg)
    job_id = _queue(client, worker, ana_id, "hello")

    assert _next(client, worker).status_code == 403
    answer = client.post(
        f"/relay/{job_id}/result",
        json={"answer": "x"},
        headers=worker,
        params={"lease_expires_at": "2030-01-01T00:00:00+00:00"},
    )
    assert answer.status_code == 403


def test_user_token_is_refused_on_worker_routes(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")

    enqueue = client.post("/relay/calls", json={"user_id": ana_id, "request": "x"}, headers=ana)
    poll = client.get(f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=ana)

    assert enqueue.status_code == 403
    assert poll.status_code == 403


def test_user_cannot_enqueue_a_relay_call_through_jobs(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, ana = bearer_and_user(db, "ana")

    resp = client.post("/jobs", json={"payload": "x", "kind": "relay.chat"}, headers=ana)

    assert resp.status_code == 403


def test_worker_jobs_next_never_leases_a_relay_call(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    _queue(client, worker_headers(cfg), ana_id, "hello")

    resp = client.get("/jobs/next", params={"kind": "relay.chat"}, headers=worker_headers(cfg))

    assert resp.status_code == 204


def test_worker_jobs_next_never_leases_a_cloud_call(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": "cloud", "kind": "relay.cloud"},
        headers=worker_headers(cfg),
    )

    resp = client.get("/jobs/next", params={"kind": "relay.cloud"}, headers=worker_headers(cfg))

    assert resp.status_code == 204


def _presence(client: TestClient, headers: dict[str, str], user_id: int) -> Any:
    return client.get("/relay/presence", params={"user_id": user_id}, headers=headers)


def test_presence_is_false_before_the_add_on_ever_polled(
    client: TestClient, db: ScratchDatabase, cfg: Config, no_polls: None
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")

    resp = _presence(client, worker_headers(cfg), ana_id)

    assert resp.status_code == 200
    assert resp.json() == {"polled_recently": False}


def test_presence_is_true_after_a_poll_with_no_call_waiting(
    client: TestClient, db: ScratchDatabase, cfg: Config, no_polls: None
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")

    assert _next(client, ana).status_code == 204
    resp = _presence(client, worker_headers(cfg), ana_id)

    assert resp.json() == {"polled_recently": True}


def test_add_on_token_is_refused_on_presence(
    client: TestClient, db: ScratchDatabase, no_polls: None
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")

    resp = _presence(client, ana, ana_id)

    assert resp.status_code == 403


def test_oversize_request_is_413_and_queues_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    cap = int(cfg.get("relay", "max_request_bytes"))

    resp = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": "x" * (cap + 1)},
        headers=worker_headers(cfg),
    )

    assert resp.status_code == 413
    assert _next(client, ana).status_code == 204


def test_next_without_kind_never_leases_a_cloud_call(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": "cloud", "kind": "relay.cloud"},
        headers=worker_headers(cfg),
    )

    assert _next(client, ana).status_code == 204


def test_next_with_cloud_kind_leases_it_and_returns_the_kind(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": "cloud", "kind": "relay.cloud"},
        headers=worker_headers(cfg),
    ).json()["id"]

    resp = client.get("/relay/next", params={"target": "cloud", "format": 2}, headers=ana)

    assert resp.status_code == 200
    assert (resp.json()["id"], resp.json()["kind"]) == (job_id, "relay.cloud")


def test_next_with_unknown_kind_is_422(client: TestClient, db: ScratchDatabase) -> None:
    _, ana = bearer_and_user(db, "ana")

    resp = client.get("/relay/next", params={"kind": "jobs.other"}, headers=ana)

    assert resp.status_code == 422


def test_create_call_with_unknown_kind_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")

    resp = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": "hi", "kind": "jobs.other"},
        headers=worker_headers(cfg),
    )

    assert resp.status_code == 422


def test_cloud_presence_is_separate_from_chat_presence(
    client: TestClient, db: ScratchDatabase, cfg: Config, no_polls: None
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")

    assert _next(client, ana).status_code == 204
    chat_only = client.get(
        "/relay/presence",
        params={"user_id": ana_id, "kind": "relay.cloud"},
        headers=worker_headers(cfg),
    )
    assert chat_only.json() == {"polled_recently": False}

    cloud_poll = {"target": "cloud", "format": 2}
    assert client.get("/relay/next", params=cloud_poll, headers=ana).status_code == 204
    cloud = client.get(
        "/relay/presence",
        params={"user_id": ana_id, "kind": "relay.cloud"},
        headers=worker_headers(cfg),
    )
    assert cloud.json() == {"polled_recently": True}


def test_oversize_cloud_request_is_413_and_queues_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    cap = int(cfg.get("relay", "max_request_bytes"))

    resp = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": "x" * (cap + 1), "kind": "relay.cloud"},
        headers=worker_headers(cfg),
    )

    assert resp.status_code == 413
    cloud_poll = {"target": "cloud", "format": 2}
    assert client.get("/relay/next", params=cloud_poll, headers=ana).status_code == 204


def test_oversize_answer_is_413_and_leaves_the_call_leased(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]
    cap = int(cfg.get("relay", "max_answer_bytes"))

    resp = client.post(
        f"/relay/{job_id}/result",
        json={"result": _result("local", "x" * (cap + 1))},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 413
    assert status.json()["status"] == "leased"


def _neutral(target: str) -> dict[str, Any]:
    return {
        "v": 2,
        "target": target,
        "task_class": "chat",
        "system": "be brief",
        "user": "hi",
        "max_tokens": 10,
    }


def _result(engine: str, text: str) -> dict[str, Any]:
    return {"v": 2, "engine": engine, "text": text}


def test_target_call_is_leased_by_target_and_next_names_the_target(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": _neutral("cloud"), "target": "cloud"},
        headers=worker_headers(cfg),
    ).json()["id"]

    resp = client.get("/relay/next", params={"target": "cloud", "format": 2}, headers=ana)

    assert resp.status_code == 200
    body = resp.json()
    assert (body["id"], body["kind"], body["target"]) == (job_id, "relay.cloud", "cloud")
    assert json.loads(body["request"])["target"] == "cloud"


def test_target_call_whose_kind_agrees_with_its_target_is_accepted(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana_token = bearer_and_user(db, "ana")

    resp = client.post(
        "/relay/calls",
        json={
            "user_id": ana_id,
            "request": _neutral("cloud"),
            "target": "cloud",
            "kind": "relay.cloud",
        },
        headers=worker_headers(cfg),
    )

    assert resp.status_code == 200
    leased = client.get("/relay/next", params={"target": "cloud", "format": 2}, headers=ana_token)
    assert (leased.status_code, leased.json()["kind"]) == (200, "relay.cloud")


def test_target_poll_records_presence_for_the_targets_kind(
    client: TestClient, db: ScratchDatabase, cfg: Config, no_polls: None
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")

    assert (
        client.get("/relay/next", params={"target": "cloud", "format": 2}, headers=ana).status_code
        == 204
    )
    cloud = _presence(client, worker_headers(cfg), ana_id)
    cloud_kind = client.get(
        "/relay/presence",
        params={"user_id": ana_id, "kind": "relay.cloud"},
        headers=worker_headers(cfg),
    )

    assert cloud_kind.json() == {"polled_recently": True}
    assert cloud.json() == {"polled_recently": False}


def test_target_call_with_kind_that_disagrees_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")

    resp = client.post(
        "/relay/calls",
        json={
            "user_id": ana_id,
            "request": _neutral("cloud"),
            "target": "cloud",
            "kind": "relay.chat",
        },
        headers=worker_headers(cfg),
    )

    assert resp.status_code == 422


def test_target_call_with_a_neutral_request_for_another_target_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")

    resp = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": _neutral("local"), "target": "cloud"},
        headers=worker_headers(cfg),
    )

    assert resp.status_code == 422


def test_target_call_with_a_model_key_in_the_request_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, _ = bearer_and_user(db, "ana")
    request = {**_neutral("cloud"), "model": "some-model"}

    resp = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": request, "target": "cloud"},
        headers=worker_headers(cfg),
    )

    assert resp.status_code == 422


def test_next_by_target_without_format_2_is_400_and_format_2_without_target_is_422(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, ana = bearer_and_user(db, "ana")

    assert client.get("/relay/next", params={"target": "local"}, headers=ana).status_code == 400
    assert client.get("/relay/next", params={"format": 2}, headers=ana).status_code == 422


def test_result_v2_is_stored_as_its_json_output(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]

    resp = client.post(
        f"/relay/{job_id}/result",
        json={"result": _result("local", "hi there")},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 204
    assert status.json() == {
        "status": "done",
        "output": {"v": 2, "engine": "local", "text": "hi there", "usage": None},
    }


def test_raw_answer_body_is_400_and_a_body_without_result_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]
    url = f"/relay/{job_id}/result"

    raw = client.post(url, json={"answer": "a"}, headers=ana, params={"lease_expires_at": lease})
    neither = client.post(url, json={}, headers=ana, params={"lease_expires_at": lease})

    assert raw.status_code == 400
    assert neither.status_code == 422


@pytest.mark.parametrize(
    "usage",
    [
        {"input_tokens": -1, "output_tokens": 0, "model": "m"},
        {"input_tokens": 0, "output_tokens": -1, "model": "m"},
        {"input_tokens": 0, "output_tokens": 0, "model": "m" * 101},
    ],
    ids=["negative-input", "negative-output", "model-over-100"],
)
def test_result_with_bad_usage_is_422_and_leaves_the_call_leased(
    client: TestClient, db: ScratchDatabase, cfg: Config, usage: dict[str, Any]
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]

    resp = client.post(
        f"/relay/{job_id}/result",
        json={"result": {**_result("cloud", "hi"), "usage": usage}},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 422
    assert status.json()["status"] == "leased"


def test_oversize_result_is_413_and_leaves_the_call_leased(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]
    cap = int(cfg.get("relay", "max_answer_bytes"))

    resp = client.post(
        f"/relay/{job_id}/result",
        json={"result": _result("cloud", "x" * cap)},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 413
    assert status.json()["status"] == "leased"


def test_non_ascii_result_is_measured_in_utf8_bytes_not_escaped_json(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]
    cap = int(cfg.get("relay", "max_answer_bytes"))
    # cap // 4 "é" is cap / 2 UTF-8 bytes (under the cap) but about 1.5 cap as ASCII-escaped JSON.
    text = "é" * (cap // 4)

    resp = client.post(
        f"/relay/{job_id}/result",
        json={"result": _result("local", text)},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 204
    assert status.json()["status"] == "done"


def test_failure_stores_the_no_engine_and_secret_blocked_reasons(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    for reason in ("no_engine", "secret_blocked"):
        job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
        lease = _next(client, ana).json()["lease_expires_at"]

        resp = client.post(
            f"/relay/{job_id}/fail",
            json={"reason": reason},
            headers=ana,
            params={"lease_expires_at": lease},
        )
        status = client.get(
            f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
        )

        assert resp.status_code == 204
        assert status.json() == {"status": "failed", "output": {"reason": reason}}


def test_failure_stores_the_secret_rule_and_where_it_was_found(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]

    resp = client.post(
        f"/relay/{job_id}/fail",
        json={"reason": "secret_blocked", "rule": "high_entropy", "found_in": "user"},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 204
    assert status.json() == {
        "status": "failed",
        "output": {"reason": "secret_blocked", "rule": "high_entropy", "found_in": "user"},
    }


def test_failure_with_a_free_text_rule_is_422_and_leaves_the_call_leased(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]

    resp = client.post(
        f"/relay/{job_id}/fail",
        json={"reason": "secret_blocked", "rule": "my own text"},
        headers=ana,
        params={"lease_expires_at": lease},
    )
    status = client.get(
        f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=worker_headers(cfg)
    )

    assert resp.status_code == 422
    assert status.json()["status"] == "leased"


def test_failure_with_an_extra_field_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    job_id = _queue(client, worker_headers(cfg), ana_id, "hello")
    lease = _next(client, ana).json()["lease_expires_at"]

    resp = client.post(
        f"/relay/{job_id}/fail",
        json={"reason": "timeout", "message": "http://internal.example"},
        headers=ana,
        params={"lease_expires_at": lease},
    )

    assert resp.status_code == 422
