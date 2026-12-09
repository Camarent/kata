"""E2E failure detail: a scan job that fails in the worker ends failed, and the reason code and the
per-provider detail reach the owner through the live core HTTP API. The core refuses free text."""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from typing import Any, get_args

import httpx
import pytest
from fakes.fake_model import FakeModel
from kata_core.jobs.failure import FailureCode, FailureOutcome
from support.scratch_db import ScratchDatabase

HTTP_TIMEOUT_SECONDS = 10.0
FAILED_WAIT_SECONDS = 20.0
POLL_SECONDS = 0.05
# The worker leases only jobs of its own user (core jobs queue is per user), so the job is queued
# by a device of that user. Same name as conftest WORKER_USER.
USER = "worker"
LAPTOP_LABEL = "e2e-laptop"
WORKER_CHECK_LABEL = "e2e-worker-check"
SCAN_KIND = "scan.classify"
# A scan page is a JSON payload: the worker parses it before it calls any provider.
PAGE_PAYLOAD = json.dumps(
    {"text": "A fraction names a part of a whole number, written with a top and a bottom."}
)
FREE_TEXT_OUTCOME = "connection refused by 10.0.0.5, see the model log"

FAILURE_CODES = frozenset(get_args(FailureCode))
FAILURE_OUTCOMES = frozenset(get_args(FailureOutcome))


@pytest.fixture
def db(shared_db: ScratchDatabase) -> ScratchDatabase:
    """The module's shared database, emptied by shared_db."""
    return shared_db


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _queue_scan(live_core: str, token: str) -> int:
    resp = httpx.post(
        f"{live_core}/jobs",
        json={"kind": SCAN_KIND, "payload": PAGE_PAYLOAD},
        headers=_bearer(token),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert resp.status_code == 200, resp.text
    return int(resp.json()["id"])


def _job_status(live_core: str, token: str, job_id: int) -> dict[str, Any]:
    resp = httpx.get(
        f"{live_core}/jobs/{job_id}", headers=_bearer(token), timeout=HTTP_TIMEOUT_SECONDS
    )
    assert resp.status_code == 200, resp.text
    data: dict[str, Any] = resp.json()
    return data


def _wait_for_failed(live_core: str, token: str, job_id: int) -> dict[str, Any]:
    deadline = time.monotonic() + FAILED_WAIT_SECONDS
    while True:
        status = _job_status(live_core, token, job_id)
        if status["status"] == "failed":
            return status
        assert time.monotonic() < deadline, f"job {job_id} did not fail: {status}"
        time.sleep(POLL_SECONDS)


def test_failed_scan_job_carries_code_and_detail(
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
    relay_addon: threading.Thread,
    running_worker: threading.Thread,
) -> None:
    # The relay add-on answers the scan's call from the fake model's empty script with a model_error failure, so the scan fails.
    laptop = enrolled(USER, LAPTOP_LABEL)
    job_id = _queue_scan(live_core, laptop)

    status = _wait_for_failed(live_core, laptop, job_id)

    assert len(fake_model.requests) >= 1, status
    output = status["output"]
    assert output["error"] in FAILURE_CODES
    detail = output.get("detail")
    assert isinstance(detail, list) and detail, output
    for entry in detail:
        assert set(entry) == {"provider", "outcome"}, entry
        assert isinstance(entry["provider"], str)
        assert entry["outcome"] in FAILURE_OUTCOMES, entry


def test_core_rejects_free_text_outcome(
    live_core: str,
    enrolled: Callable[[str, str], str],
) -> None:
    laptop = enrolled(USER, LAPTOP_LABEL)
    worker = enrolled(USER, WORKER_CHECK_LABEL)
    job_id = _queue_scan(live_core, laptop)

    # No worker runs in this case: the test leases the job itself as the worker device.
    lease = httpx.get(
        f"{live_core}/jobs/next",
        params={"kind": SCAN_KIND},
        headers=_bearer(worker),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert lease.status_code == 200, lease.text
    assert lease.json()["id"] == job_id

    fail = httpx.post(
        f"{live_core}/jobs/{job_id}/fail",
        json={"detail": [{"provider": "local", "outcome": FREE_TEXT_OUTCOME}]},
        headers=_bearer(worker),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert fail.status_code == 422, fail.text

    # The refused call changed nothing: the job is still leased, not failed.
    assert _job_status(live_core, laptop, job_id)["status"] == "leased"
