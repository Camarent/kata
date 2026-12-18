"""Scan graph, cloud only, end to end: a live core, the real worker and the real output hook.

`[models] local_enabled` is off (KATA_MODELS_LOCAL_ENABLED), so a `scan.graph` job leases the cloud route alone.
A scripted add-on answers the cloud lease with a D10 reply. A second add-on leases the local target and records
every call, which must be none. The job goes in through the HTTP job route and comes out through the output route,
so the registered output hook stores the rows. No model and no network are reached.
"""

from __future__ import annotations

import json
import os
import threading
import time
from typing import Any

import httpx
import pytest
from kata_core.config import Config, load_config
from kata_core.relay import service as relay_service
from support.oidc import bearer_and_user

USER = "learner"
OTHER_USER = "other-learner"
ADD_ON_LABEL = "e2e-scan-graph-add-on"
CLOUD_TARGET = "cloud"
LOCAL_TARGET = "local"
LOCAL_ENABLED_ENV = "KATA_MODELS_LOCAL_ENABLED"
SCAN_GRAPH_KIND = "scan.graph"
PROMPT_VERSION = "scan-graph-1"
PAGE_KEY = "e2e/ratios"
PAGE_URL = "https://example.test/ratios"
PAGE_TITLE = "Ratios"
PAGE_TEXT = (
    "A ratio compares two quantities by dividing one by the other.\n\n"
    "A rate is a ratio of two different units."
)
D10_REPLY = "\n".join(
    [
        "TOPIC: Maths > Ratios",
        "CONCEPT: Ratio | alias: proportion",
        "POINT: What does a ratio compare? | Two quantities by division"
        " | A ratio compares two quantities by dividing one by the other | core",
        "POINT: Why is a rate a ratio? | It divides two different units"
        " | A rate is a ratio of two different units | detail | type: why",
        "MENTIONED: Euclid",
    ]
)
EXPECTED_COUNTS = {
    "topics": 1,
    "concepts": 1,
    "points": 2,
    "contexts": 0,
    "mentions": 1,
    "edges": 0,
}
CLOUD_USAGE = {"input_tokens": 11, "output_tokens": 7, "model": "claude-haiku-5-5"}
HTTP_TIMEOUT_SECONDS = 10.0
JOB_WAIT_SECONDS = 60.0
JOB_POLL_SECONDS = 0.2
ADD_ON_POLL_SECONDS = 0.1
THREAD_JOIN_TIMEOUT_SECONDS = 10.0
TERMINAL_STATUSES = frozenset({"done", "failed"})


@pytest.fixture
def cfg(cfg: Config, monkeypatch: pytest.MonkeyPatch) -> Config:
    """The shared `cfg` with local tiers off. The env var also reaches the worker, which loads its own config."""
    monkeypatch.setenv(LOCAL_ENABLED_ENV, "false")
    return load_config(env=os.environ)


@pytest.fixture(autouse=True)
def fresh_poll_times(monkeypatch: pytest.MonkeyPatch) -> None:
    """Empty the core's in-process poll times: an earlier test's cloud poll must not make this one's add-on look present."""
    monkeypatch.setattr(relay_service, "_last_poll", {})


def _cloud_reply() -> dict[str, Any]:
    """A contract v2 neutral result of the cloud engine: the D10 lines of the page."""
    return {"v": 2, "engine": "cloud", "text": D10_REPLY, "usage": CLOUD_USAGE}


class ScriptedAddon:
    """An add-on that leases the calls of one `target` and answers each with the same neutral result.

    Each leased call is recorded in `leased`. Used as a context manager: the polling thread is joined on exit.
    """

    def __init__(self, core_base: str, token: str, target: str) -> None:
        self._core = core_base
        self._token = token
        self._target = target
        self.leased: list[dict[str, Any]] = []
        self._stop = threading.Event()
        self._failure: BaseException | None = None
        self._thread = threading.Thread(target=self._run, name=f"e2e-{target}-add-on", daemon=True)

    def __enter__(self) -> ScriptedAddon:
        self._thread.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self._stop.set()
        self._thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
        assert not self._thread.is_alive(), "scripted add-on thread did not stop"
        if self._failure is not None:
            raise self._failure

    def _run(self) -> None:
        headers = {"Authorization": f"Bearer {self._token}"}
        try:
            with httpx.Client(
                base_url=self._core, headers=headers, timeout=HTTP_TIMEOUT_SECONDS
            ) as client:
                while not self._stop.is_set():
                    self._serve_one(client)
        except BaseException as exc:  # noqa: BLE001 - any add-on failure must reach the test thread, not die here
            self._failure = exc

    def _serve_one(self, client: httpx.Client) -> None:
        polled = client.get("/relay/next", params={"target": self._target, "format": 2})
        if polled.status_code == 204:
            self._stop.wait(ADD_ON_POLL_SECONDS)
            return
        call = polled.json()
        self.leased.append(call)
        answered = client.post(
            f"/relay/{call['id']}/result",
            params={"lease_expires_at": call["lease_expires_at"]},
            json={"result": _cloud_reply()},
        )
        assert answered.status_code == 204, answered.text


def _enroll(db: Any, name: str) -> tuple[int, str]:
    """Sign user `name` in. Return its user id and its bearer token (fake OIDC subject)."""
    uid, headers = bearer_and_user(db, name)
    return uid, headers["Authorization"].removeprefix("Bearer ")


def _scan_job(core_base: str, token: str) -> dict[str, Any]:
    """Queue one `scan.graph` job of the test page for the token's user and wait until it is done or failed."""
    headers = {"Authorization": f"Bearer {token}"}
    payload = json.dumps(
        {"page_key": PAGE_KEY, "url": PAGE_URL, "title": PAGE_TITLE, "text": PAGE_TEXT}
    )
    enqueued = httpx.post(
        f"{core_base}/jobs",
        json={"payload": payload, "kind": SCAN_GRAPH_KIND},
        headers=headers,
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert enqueued.status_code == 200, enqueued.text
    job_id = enqueued.json()["id"]
    deadline = time.monotonic() + JOB_WAIT_SECONDS
    while True:
        status = httpx.get(
            f"{core_base}/jobs/{job_id}", headers=headers, timeout=HTTP_TIMEOUT_SECONDS
        ).json()
        if status["status"] in TERMINAL_STATUSES:
            return status
        assert time.monotonic() < deadline, f"job {job_id} not finished: {status}"
        time.sleep(JOB_POLL_SECONDS)


def test_scan_graph_leases_cloud_route_and_stores_the_rows(
    live_core: str,
    db: Any,
    running_worker: Any,
) -> None:
    user_id, token = _enroll(db, USER)
    with (
        ScriptedAddon(live_core, token, CLOUD_TARGET) as cloud,
        ScriptedAddon(live_core, token, LOCAL_TARGET) as local,
    ):
        done = _scan_job(live_core, token)

    assert local.leased == [], local.leased
    assert done["status"] == "done", done
    assert [call["target"] for call in cloud.leased] == [CLOUD_TARGET], cloud.leased
    assert done["output"]["counts"] == EXPECTED_COUNTS, done["output"]
    assert done["output"]["prompt_version"] == PROMPT_VERSION, done["output"]
    assert done["output"]["bad_lines"] == 0, done["output"]

    with db.connect() as conn:
        topics = conn.execute(
            "SELECT count(*) FROM kg_topics WHERE norm_name = 'ratios'"
        ).fetchone()
        concepts = conn.execute(
            "SELECT count(*) FROM kg_concepts WHERE norm_name = 'ratio'"
        ).fetchone()
        points = conn.execute(
            "SELECT count(*) FROM kg_points WHERE owner_user_id = %s", (user_id,)
        ).fetchone()
    assert topics[0] == 1, topics
    assert concepts[0] == 1, concepts
    assert points[0] == 2, points


def test_second_user_sees_only_public_points(
    live_core: str,
    db: Any,
    running_worker: Any,
) -> None:
    user_id, token = _enroll(db, USER)
    other_id, _ = _enroll(db, OTHER_USER)
    with (
        ScriptedAddon(live_core, token, CLOUD_TARGET),
        ScriptedAddon(live_core, token, LOCAL_TARGET),
    ):
        done = _scan_job(live_core, token)
    assert done["status"] == "done", done

    with db.connect() as conn:
        visible_to_other = conn.execute(
            "SELECT count(*) FROM kg_points WHERE owner_user_id IS NULL OR owner_user_id = %s",
            (other_id,),
        ).fetchone()
        public = conn.execute(
            "SELECT count(*) FROM kg_points WHERE owner_user_id IS NULL"
        ).fetchone()
        owned = conn.execute(
            "SELECT count(*) FROM kg_points WHERE owner_user_id = %s", (user_id,)
        ).fetchone()
    assert public[0] == 0, public
    assert visible_to_other[0] == 0, visible_to_other
    assert owned[0] == 2, owned
