"""E2E scan with broken closers: a classify job and then extract jobs whose fake model replies lack closers.

The fake model replies are the shapes seen from a real local model, copied by hand. Extract jobs are queued one
at a time so the fake model's reply order is the job order. Nothing calls a real model.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from fakes.fake_model import FakeModel
from kata_core.jobs.queue import enqueue
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_worker.core_client import CoreClient
from support.scratch_db import ScratchDatabase

HTTP_TIMEOUT_SECONDS = 10.0
WAIT_SECONDS = 30.0
POLL_SECONDS = 0.05
# The worker leases only jobs of its own user. Same name as conftest WORKER_USER.
USER = "worker"
LAPTOP_LABEL = "e2e-laptop"
PAGE_KEY = "e2e-broken-closers"
ITEM_TEXT = "A fraction names a part of a whole number, written with a top and a bottom."
CLASSIFY_PAYLOAD = json.dumps({"page_key": PAGE_KEY, "text": ITEM_TEXT})
CLASSIFY_REPLY = json.dumps({"area": "Maths", "topic": "Fractions", "candidates": []})
GARBAGE_REPLIES = ["this is not json at all", "still no json here { ["]
GARBAGE_SPARE = 2


def _concept(name: str) -> dict[str, Any]:
    return {"word": name, "name": name, "definition": f"{name} is a maths idea.", "candidates": []}


def _reply(name: str) -> str:
    return json.dumps({"blocks": [{"id": 1, "concepts": [_concept(name)]}]})


# (name, reply text, repaired). Valid reply minus its last "]}" and minus only its last "]" before the final "}".
CASES: list[tuple[str, str, bool]] = [
    ("Numerator", _reply("Numerator")[:-2], True),
    ("Denominator", _reply("Denominator")[:-2] + "}", True),
    ("Fraction", _reply("Fraction"), False),
    ("Quotient", _reply("Quotient")[:-2], True),
]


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


def _queue_extract(db: ScratchDatabase, owner: int) -> int:
    with db.connect() as conn:
        category = ensure_category(conn, "Maths")
        topic = ensure_topic(conn, category, "Fractions", owner_user_id=None)
        payload = json.dumps(
            {
                "area_id": category,
                "topic_id": topic,
                "page_key": PAGE_KEY,
                "blocks": [{"id": 1, "text": ITEM_TEXT}],
            }
        )
        job_id = enqueue(conn, owner, payload, kind="scan.extract")
        conn.commit()
    return int(job_id)


def _owner_id(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (USER,)).fetchone()
    assert row is not None, f"user {USER} not enrolled"
    return int(row[0])


@pytest.fixture
def posted_outputs(monkeypatch: pytest.MonkeyPatch) -> dict[int, dict[str, Any]]:
    """The outputs the worker posts, by job id. The core hook rewrites the stored output, so `repaired` is seen here."""
    posted: dict[int, dict[str, Any]] = {}
    real = CoreClient.output

    def record(self: CoreClient, job_id: int, output: dict[str, Any]) -> Any:
        posted[job_id] = output
        return real(self, job_id, output)

    monkeypatch.setattr(CoreClient, "output", record)
    return posted


def test_scan_with_broken_closers_ends_with_every_extract_job_done(
    db: ScratchDatabase,
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
    relay_addon: threading.Thread,
    posted_outputs: dict[int, dict[str, Any]],
    running_worker: threading.Thread,
) -> None:
    laptop = enrolled(USER, LAPTOP_LABEL)
    owner = _owner_id(db)
    fake_model.add_reply(CLASSIFY_REPLY)
    for _name, reply, _repaired in CASES:
        fake_model.add_reply(reply)

    resp = httpx.post(
        f"{live_core}/jobs",
        json={"kind": "scan.classify", "payload": CLASSIFY_PAYLOAD},
        headers=_bearer(laptop),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert resp.status_code == 200, resp.text
    classify = _wait_end(live_core, laptop, int(resp.json()["id"]))
    assert classify["status"] == "done", classify

    ended: list[tuple[int, dict[str, Any], bool]] = []
    for _name, _reply_text, repaired in CASES:
        job_id = _queue_extract(db, owner)
        ended.append((job_id, _wait_end(live_core, laptop, job_id), repaired))

    for job_id, status, repaired in ended:
        assert status["status"] == "done", status
        assert posted_outputs[job_id].get("repaired", False) is repaired, posted_outputs[job_id]
        stored = status["output"]["blocks"]
        assert [len(block["concepts"]) for block in stored] == [1], stored
    with db.connect() as conn:
        failed = conn.execute("SELECT count(*) FROM jobs WHERE status = 'failed'").fetchone()
    assert failed is not None and failed[0] == 0


def test_garbage_reply_fails_the_extract_job_with_parse_error(
    db: ScratchDatabase,
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
    relay_addon: threading.Thread,
    running_worker: threading.Thread,
) -> None:
    laptop = enrolled(USER, LAPTOP_LABEL)
    owner = _owner_id(db)
    # The worker asks twice ([worker] model_attempts); the spare replies are kept in case the setting grows.
    for reply in GARBAGE_REPLIES * GARBAGE_SPARE:
        fake_model.add_reply(reply)

    status = _wait_end(live_core, laptop, _queue_extract(db, owner))

    assert status["status"] == "failed", status
    # A bad local reply moves to the cloud once (route table); the e2e config has no cloud key, so the job
    # ends with the cloud's own typed reason, and the detail keeps the local outcome ahead of it.
    assert status["output"]["error"] == "no_cloud_key", status
    detail = [(entry["provider"], entry["outcome"]) for entry in status["output"]["detail"]]
    assert detail == [("local", "parse_error"), ("cloud", "no_cloud_key")], status
    assert len(fake_model.requests) >= 1  # one local try, then the cloud once
