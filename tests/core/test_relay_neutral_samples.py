"""Adapter results captured from a real Ollama server validate as contract v2 and post to the core.

The samples live in tests/fixtures/ollama/adapter_results.json. Each entry is what the add-on
adapter returns for one call: a `kind`, the answer `text` and the `usage` with the answering model.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.relay.contract import NeutralResult
from pydantic import ValidationError
from support.oidc import bearer_and_user, worker_headers
from support.scratch_db import ScratchDatabase

SAMPLES_RELPATH = Path("tests", "fixtures", "ollama", "adapter_results.json")


def _samples_path() -> Path:
    for folder in Path(__file__).resolve().parents:
        candidate = folder / SAMPLES_RELPATH
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"{SAMPLES_RELPATH} not found above {__file__}")


def _load_samples() -> dict[str, dict[str, Any]]:
    samples: dict[str, dict[str, Any]] = json.loads(_samples_path().read_text(encoding="utf-8"))
    return samples


def _as_result(entry: dict[str, Any]) -> dict[str, Any]:
    """Shape one adapter entry as a contract v2 result: drop the adapter `kind`, add `v` and engine."""
    assert entry["kind"] == "ok"
    body = {key: value for key, value in entry.items() if key != "kind"}
    return {"v": 2, "engine": "local", **body}


def _queue_and_lease(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> tuple[int, dict[str, str], str]:
    ana_id, ana = bearer_and_user(db, "ana")
    resp = client.post(
        "/relay/calls", json={"user_id": ana_id, "request": "hello"}, headers=worker_headers(cfg)
    )
    assert resp.status_code == 200
    job_id: int = resp.json()["id"]
    lease: str = client.get(
        "/relay/next", params={"target": "local", "format": 2}, headers=ana
    ).json()["lease_expires_at"]
    return job_id, ana, lease


def test_every_adapter_sample_validates_as_neutral_result() -> None:
    samples = _load_samples()
    models = {entry["usage"]["model"] for entry in samples.values()}

    assert len(samples) >= 2
    assert any(model.startswith("kata-l") for model in models)
    assert any(model.startswith("kata-m") for model in models)
    for name, entry in samples.items():
        result = NeutralResult.model_validate(_as_result(entry))
        assert result.usage is not None, name


@pytest.mark.parametrize("name", sorted(_load_samples()))
def test_sample_result_is_accepted_by_post_result(
    name: str, client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    result = _as_result(_load_samples()[name])
    job_id, ana, lease = _queue_and_lease(client, db, cfg)

    resp = client.post(
        f"/relay/{job_id}/result",
        json={"result": result},
        headers=ana,
        params={"lease_expires_at": lease},
    )

    assert resp.status_code == 204


def test_sample_without_usage_model_is_refused_as_validation_error_and_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    name = sorted(_load_samples())[0]
    broken = copy.deepcopy(_as_result(_load_samples()[name]))
    del broken["usage"]["model"]
    job_id, ana, lease = _queue_and_lease(client, db, cfg)

    with pytest.raises(ValidationError):
        NeutralResult.model_validate(broken)
    resp = client.post(
        f"/relay/{job_id}/result",
        json={"result": broken},
        headers=ana,
        params={"lease_expires_at": lease},
    )

    assert resp.status_code == 422
