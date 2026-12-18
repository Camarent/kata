"""E2E source read with the live core, the running worker and the FakeModel fake.

The user creates a track through the API, then posts a source body to the source-reads route. The worker
asks the fake model, which stands in for the local model; no real model and no cloud API is called. Waits are
bounded polls on the job status. The fake replies are scripted per test.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from typing import Any

import httpx
from fakes.fake_model import FakeModel
from kata_core.storage.taxonomy import list_visible_topics
from support.scratch_db import ScratchDatabase

HTTP_TIMEOUT_SECONDS = 10.0
WAIT_SECONDS = 30.0
POLL_SECONDS = 0.05
# The worker leases only jobs of its own user. Same name as conftest WORKER_USER.
USER = "worker"
LAPTOP_LABEL = "e2e-source-read"
TRACK_NAME = "Biology course"
TRACK_DEADLINE = "2027-06-30"
SOURCE_BODY = "Cells divide by mitosis, and a nucleus holds the genes."
GARBAGE_REPLIES = ["this is not json at all", "still no json here { ["]
GARBAGE_SPARE = 2

OK_CONCEPTS = [
    {"area": "Biology", "topic": "Cells", "name": "Mitosis"},
    {"area": "Biology", "topic": "Cells", "name": "Nucleus"},
]
# The valid reply minus its last "]}": the closers are missing, the worker repairs them.
OK_REPLY = json.dumps({"concepts": OK_CONCEPTS})[:-2]
HOSTILE_CONCEPTS = [
    {"area": "Biology", "topic": "Cells", "name": "Mitosis"},
    {"area": "Biology", "topic": "Cells", "name": "Nu\u0007cleus"},
]
HOSTILE_REPLY = json.dumps({"concepts": HOSTILE_CONCEPTS})


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _status(live_core: str, token: str, job_id: int) -> dict[str, Any]:
    resp = httpx.get(
        f"{live_core}/jobs/{job_id}", headers=_bearer(token), timeout=HTTP_TIMEOUT_SECONDS
    )
    assert resp.status_code == 200, resp.text
    data: dict[str, Any] = resp.json()
    return data


def _wait_end(live_core: str, token: str, job_id: int) -> dict[str, Any]:
    """Poll (bounded) until the job is done or failed."""
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        status = _status(live_core, token, job_id)
        if status["status"] in {"done", "failed"}:
            return status
        assert time.monotonic() < deadline, f"job {job_id} did not end: {status}"
        time.sleep(POLL_SECONDS)


def _owner_id(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (USER,)).fetchone()
    assert row is not None, f"user {USER} not enrolled"
    return int(row[0])


def _create_track(live_core: str, token: str) -> int:
    resp = httpx.post(
        f"{live_core}/v1/tracks",
        json={"name": TRACK_NAME, "deadline": TRACK_DEADLINE},
        headers=_bearer(token),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert resp.status_code == 201, resp.text
    return int(resp.json()["id"])


def _post_source_read(live_core: str, token: str, track_id: int) -> int:
    resp = httpx.post(
        f"{live_core}/v1/tracks/{track_id}/source-reads",
        json={"body": SOURCE_BODY},
        headers=_bearer(token),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert resp.status_code == 202, resp.text
    return int(resp.json()["job_id"])


def test_source_read_ends_done_with_rows_for_the_user(
    db: ScratchDatabase,
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
    relay_addon: threading.Thread,
    running_worker: threading.Thread,
) -> None:
    laptop = enrolled(USER, LAPTOP_LABEL)
    owner = _owner_id(db)
    fake_model.add_reply(OK_REPLY)
    track_id = _create_track(live_core, laptop)

    status = _wait_end(live_core, laptop, _post_source_read(live_core, laptop, track_id))

    assert status["status"] == "done", status
    rows = status["output"]["rows"]
    assert len(rows) == 2, rows
    assert status["output"]["dropped"] == 0, status
    with db.connect() as conn:
        visible_topics = {int(row[0]) for row in list_visible_topics(conn, owner)}
        for row in rows:
            found = conn.execute(
                "SELECT topic_id FROM concepts WHERE id = %s", (row["id"],)
            ).fetchone()
            assert found is not None and int(found[0]) in visible_topics, row


def test_garbage_reply_fails_the_source_read_job_with_parse_error(
    db: ScratchDatabase,
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
    relay_addon: threading.Thread,
    running_worker: threading.Thread,
) -> None:
    laptop = enrolled(USER, LAPTOP_LABEL)
    # The worker asks twice ([worker] model_attempts); the spare replies are kept in case the setting grows.
    for reply in GARBAGE_REPLIES * GARBAGE_SPARE:
        fake_model.add_reply(reply)
    track_id = _create_track(live_core, laptop)

    status = _wait_end(live_core, laptop, _post_source_read(live_core, laptop, track_id))

    assert status["status"] == "failed", status
    # A bad local reply moves to the cloud once (route table); the e2e config has no cloud key, so the job
    # ends with the cloud's own typed reason, and the detail keeps the local outcome ahead of it.
    assert status["output"]["error"] == "no_cloud_key", status
    detail = [(entry["provider"], entry["outcome"]) for entry in status["output"]["detail"]]
    assert detail == [("local", "parse_error"), ("cloud", "no_cloud_key")], status
    assert len(fake_model.requests) >= 1  # one local try, then the cloud once


def test_hostile_name_is_dropped_and_counted_and_valid_rows_stay(
    db: ScratchDatabase,
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
    relay_addon: threading.Thread,
    running_worker: threading.Thread,
) -> None:
    laptop = enrolled(USER, LAPTOP_LABEL)
    fake_model.add_reply(HOSTILE_REPLY)
    track_id = _create_track(live_core, laptop)

    status = _wait_end(live_core, laptop, _post_source_read(live_core, laptop, track_id))

    assert status["status"] == "done", status
    assert len(status["output"]["rows"]) == 1, status
    assert status["output"]["dropped"] == 1, status


def test_model_sees_the_source_text_only_in_the_json_source_field(
    db: ScratchDatabase,
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
    relay_addon: threading.Thread,
    running_worker: threading.Thread,
) -> None:
    laptop = enrolled(USER, LAPTOP_LABEL)
    fake_model.add_reply(OK_REPLY)
    track_id = _create_track(live_core, laptop)

    status = _wait_end(live_core, laptop, _post_source_read(live_core, laptop, track_id))

    assert status["status"] == "done", status
    assert fake_model.requests, "the fake model saw no request"
    for req in fake_model.requests:
        assert json.loads(req.body["user"]) == {"source": SOURCE_BODY}
        assert SOURCE_BODY not in req.body["system"]
