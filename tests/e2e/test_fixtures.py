"""Checks that the e2e fixtures serve real HTTP, issue distinct device tokens and run the worker."""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable

import httpx
import pytest
from fakes.fake_model import FakeModel
from support.scratch_db import ScratchDatabase

POLL_STEP_SECONDS = 0.05
HTTP_TIMEOUT_SECONDS = 10.0
# Count of polls with an unchanged job status before the test fails; it catches a worker thread
# that is alive but stuck (hung model call), which the is_alive check cannot see. 400 polls at
# POLL_STEP_SECONDS is 20 s, the same stall budget the old wall-clock deadline allowed.
MAX_UNCHANGED_POLLS = 400


@pytest.fixture
def db(shared_db: ScratchDatabase) -> ScratchDatabase:
    """The module's shared database, emptied by shared_db."""
    return shared_db


@pytest.mark.smoke
def test_live_core_answers_over_http_and_requires_a_token(live_core: str) -> None:
    resp = httpx.get(f"{live_core}/auth/me", timeout=HTTP_TIMEOUT_SECONDS)
    assert resp.status_code == 401


def test_enrolled_users_bearer_reaches_auth_me(
    live_core: str, enrolled: Callable[[str, str], str]
) -> None:
    phone = enrolled("ana", "phone")
    laptop = enrolled("ana", "laptop")
    assert phone == laptop  # one OIDC subject per user: both bearers are the same identity
    for token in (phone, laptop):
        resp = httpx.get(
            f"{live_core}/auth/me",
            headers={"Authorization": f"Bearer {token}"},
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert resp.status_code == 200


@pytest.mark.smoke
def test_running_worker_tags_a_queued_job(
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
    relay_addon: threading.Thread,
    running_worker: threading.Thread,
) -> None:
    fake_model.add_reply(json.dumps({"category": "Languages", "topic": "Python"}))
    headers = {"Authorization": f"Bearer {enrolled('worker', 'client-phone')}"}

    queued = httpx.post(
        f"{live_core}/jobs",
        json={"payload": "tag this"},
        headers=headers,
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert queued.status_code == 200
    job_id = queued.json()["id"]

    # Observable-state wait, no wall-clock deadline: only the worker thread can finish the job,
    # so a dead worker is the failure, not elapsed time. Each request is bounded by its timeout.
    unchanged_polls = 0
    last_status = None
    while True:
        status = httpx.get(
            f"{live_core}/jobs/{job_id}", headers=headers, timeout=HTTP_TIMEOUT_SECONDS
        ).json()
        if status["status"] == "done":
            break
        assert status["status"] != "failed", f"job {job_id} failed: {status}"
        assert running_worker.is_alive(), f"worker died before job {job_id} was done: {status}"
        unchanged_polls = unchanged_polls + 1 if status == last_status else 0
        last_status = status
        assert unchanged_polls < MAX_UNCHANGED_POLLS, f"job {job_id} made no progress: {status}"
        time.sleep(POLL_STEP_SECONDS)

    assert status["topic"] is not None
    assert running_worker.is_alive()
    assert len(fake_model.requests) == 1
