"""Fail calls carry per-provider `detail` next to the reason code, validated before anything is stored."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase


def _enqueue_and_lease(client: TestClient, db: ScratchDatabase) -> tuple[int, dict[str, str]]:
    headers = bearer_for(db, "ana")
    resp = client.post("/jobs", json={"payload": "tag this"}, headers=headers)
    assert resp.status_code == 200
    job_id: int = resp.json()["id"]
    client.get("/jobs/next", headers=headers)
    return job_id, headers


def test_fail_with_code_and_detail_stores_both(client: TestClient, db: ScratchDatabase) -> None:
    job_id, headers = _enqueue_and_lease(client, db)
    detail = [
        {"provider": "relay", "outcome": "timeout"},
        {"provider": "local_vision", "outcome": "no_vision"},
    ]
    resp = client.post(
        f"/jobs/{job_id}/fail",
        json={"error": "relay_timeout", "detail": detail},
        headers=headers,
    )
    assert resp.status_code == 204
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["status"] == "failed"
    assert status["output"] == {"error": "relay_timeout", "detail": detail}


@pytest.mark.parametrize("code", ["no_cloud_key", "no_engine", "secret_blocked"])
def test_new_and_existing_failure_codes_store_the_code_and_detail(
    client: TestClient, db: ScratchDatabase, code: str
) -> None:
    job_id, headers = _enqueue_and_lease(client, db)
    detail = [{"provider": "anthropic", "outcome": "not_configured"}]
    resp = client.post(
        f"/jobs/{job_id}/fail",
        json={"error": code, "detail": detail},
        headers=headers,
    )
    assert resp.status_code == 204
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["output"] == {"error": code, "detail": detail}


@pytest.mark.parametrize(
    "detail",
    [
        pytest.param([{"provider": "relay", "outcome": "some free text"}], id="free_text_outcome"),
        pytest.param([{"provider": "relay/cloud", "outcome": "timeout"}], id="provider_with_slash"),
        pytest.param([{"provider": "my relay", "outcome": "timeout"}], id="provider_with_space"),
        pytest.param(
            [{"provider": f"p{i}", "outcome": "skipped"} for i in range(9)],
            id="nine_entries",
        ),
    ],
)
def test_detail_outside_the_contract_is_422_and_leaves_job_leased(
    client: TestClient, db: ScratchDatabase, detail: list[dict[str, Any]]
) -> None:
    job_id, headers = _enqueue_and_lease(client, db)
    resp = client.post(
        f"/jobs/{job_id}/fail",
        json={"error": "model_error", "detail": detail},
        headers=headers,
    )
    assert resp.status_code == 422
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["status"] == "leased"
    assert status["output"] is None


def test_detail_of_eight_entries_is_accepted(client: TestClient, db: ScratchDatabase) -> None:
    job_id, headers = _enqueue_and_lease(client, db)
    detail = [{"provider": f"p{i}", "outcome": "skipped"} for i in range(8)]
    resp = client.post(
        f"/jobs/{job_id}/fail",
        json={"error": "model_error", "detail": detail},
        headers=headers,
    )
    assert resp.status_code == 204
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["output"] == {"error": "model_error", "detail": detail}


def test_secret_blocked_outcome_with_rule_and_found_in_is_stored_and_returned(
    client: TestClient, db: ScratchDatabase
) -> None:
    job_id, headers = _enqueue_and_lease(client, db)
    detail = [
        {
            "provider": "relay",
            "outcome": "secret_blocked",
            "rule": "github_token",
            "found_in": "system",
        }
    ]
    resp = client.post(
        f"/jobs/{job_id}/fail",
        json={"error": "secret_blocked", "detail": detail},
        headers=headers,
    )
    assert resp.status_code == 204
    status = client.get(f"/jobs/{job_id}", headers=headers).json()
    assert status["output"] == {"error": "secret_blocked", "detail": detail}
