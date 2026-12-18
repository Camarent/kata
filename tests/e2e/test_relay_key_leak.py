"""Cloud key leak: the add-on's cloud key never appears in a core response, a DB row or a log line.

Live core on loopback and the worker's real loop, as in test_relay_cloud. The fake add-on leases each
cloud call, calls the fake Anthropic host (tests/browser/fake_anthropic.py) with a synthetic key marker
in the x-api-key header, then answers the core: a neutral result on 200, a `fail` on any other status.
The marker must reach the fake host and nowhere in the core.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from typing import Any

import httpx
import pytest

from kata_core.config import Config
from kata_core.relay import service as relay_service
from support.oidc import FAKE_PREFIX

from browser.fake_anthropic import RecordedRequest, fake_anthropic

WORKER_USER = "worker"
WORKER_LABEL = "worker-device"
USER = "learner"
ADD_ON_LABEL = "e2e-add-on"
HTTP_TIMEOUT_SECONDS = 10.0
JOB_WAIT_SECONDS = 60.0
JOB_POLL_SECONDS = 0.2
ADD_ON_POLL_SECONDS = 0.1
THREAD_JOIN_TIMEOUT_SECONDS = 10.0
TAG_KIND = "tag"
CLOUD_KIND = "relay.cloud"
# The worker reads [targets] tag from this env override (KATA_<SECTION>_<FIELD>): "cloud" sends the call to the add-on.
TARGETS_TAG_ENV = "KATA_TARGETS_TAG"
CLOUD_TARGET = "cloud"
LESSON_TEXT = "A ratio compares two quantities by dividing one by the other."
RELAY_TOPIC = {"category": "Maths", "topic": "Ratios"}
TERMINAL_STATUSES = frozenset({"done", "failed"})
MESSAGES_PATH = "/v1/messages"
CLOUD_MODEL = "claude-e2e-cloud"
CLOUD_USAGE = {"input_tokens": 11, "output_tokens": 7}
# A synthetic key: it only ever travels to the loopback fake host.
KEY_MARKER = "sk-ant-e2e-synthetic-leak-marker-0001"
AUTH_FAILURE_STATUS = 401
AUTH_REASON = "auth"
# The DB tables that hold relay calls and usage: every text column of each is scanned for the marker.
LEAK_TABLES = ("jobs", "usage_daily", "usage_addon_daily")
HTTP_OK = 200


@pytest.fixture
def enrolled(cfg: Config, enrolled: Any) -> Any:
    """The shared `enrolled`, except the worker is a machine caller: the relay routes accept only that."""
    machine_sub = f"{cfg.get('oidc', 'machine_sub_prefix')}{WORKER_USER}"

    def _enrolled(name: str, label: str) -> str:
        if name == WORKER_USER:
            return f"{FAKE_PREFIX}{machine_sub}"
        return str(enrolled(name, label))

    return _enrolled


@pytest.fixture(autouse=True)
def fresh_poll_times(monkeypatch: pytest.MonkeyPatch) -> None:
    """Empty the core's in-process poll times: an earlier test's cloud poll must not make this one's add-on look present."""
    monkeypatch.setattr(relay_service, "_last_poll", {})


@pytest.fixture
def cloud_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """Send the tag class to the cloud target alone. Set before running_worker loads its config."""
    # The route table sends a class to the cloud alone when local is off ([models] local_enabled).
    monkeypatch.setenv("KATA_MODELS_LOCAL_ENABLED", "false")
    monkeypatch.setenv(TARGETS_TAG_ENV, CLOUD_TARGET)


def _result_body(text: str) -> dict[str, Any]:
    """A contract v2 neutral result from the cloud engine, with the usage the add-on reports."""
    return {
        "v": 2,
        "engine": "cloud",
        "text": text,
        "usage": {
            "input_tokens": CLOUD_USAGE["input_tokens"],
            "output_tokens": CLOUD_USAGE["output_tokens"],
            "model": CLOUD_MODEL,
        },
    }


class KeyedAddon:
    """The add-on's relay.cloud loop: calls the fake Anthropic host with the key, then answers the core.

    Records the id of each leased call and the status the fake host answered with. Used as a context
    manager: the polling thread runs inside the `with` block and is joined on exit.
    """

    def __init__(self, core_base: str, token: str, anthropic_base: str) -> None:
        self._core = core_base
        self._token = token
        self._anthropic = anthropic_base
        self.call_ids: list[int] = []
        self.upstream_statuses: list[int] = []
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="e2e-keyed-addon", daemon=True)

    def __enter__(self) -> KeyedAddon:
        self._thread.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self._stop.set()
        self._thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
        assert not self._thread.is_alive(), "keyed add-on thread did not stop"

    def _run(self) -> None:
        headers = {"Authorization": f"Bearer {self._token}"}
        with httpx.Client(
            base_url=self._core, headers=headers, timeout=HTTP_TIMEOUT_SECONDS
        ) as client:
            while not self._stop.is_set():
                self._serve_one(client)

    def _serve_one(self, client: httpx.Client) -> None:
        polled = client.get("/relay/next", params={"target": CLOUD_TARGET, "format": 2})
        if polled.status_code == 204:
            self._stop.wait(ADD_ON_POLL_SECONDS)
            return
        call = polled.json()
        self.call_ids.append(call["id"])
        upstream = httpx.post(
            f"{self._anthropic}{MESSAGES_PATH}",
            headers={"x-api-key": KEY_MARKER, "anthropic-version": "2023-06-01"},
            json={
                "model": CLOUD_MODEL,
                "max_tokens": 16,
                "messages": [{"role": "user", "content": "hi"}],
            },
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        self.upstream_statuses.append(upstream.status_code)
        lease = {"lease_expires_at": call["lease_expires_at"]}
        if upstream.status_code == HTTP_OK:
            answered = client.post(
                f"/relay/{call['id']}/result",
                params=lease,
                json={"result": _result_body(json.dumps(RELAY_TOPIC))},
            )
        else:
            answered = client.post(
                f"/relay/{call['id']}/fail",
                params=lease,
                json={"reason": AUTH_REASON},
            )
        assert answered.status_code == 204, answered.text


def _tag_job(core_base: str, token: str, payload: str) -> dict[str, Any]:
    """Enqueue one tag job of `payload` for the token's user and wait until it is done or failed."""
    headers = {"Authorization": f"Bearer {token}"}
    enqueued = httpx.post(
        f"{core_base}/jobs",
        json={"payload": payload, "kind": TAG_KIND},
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


def _core_texts(
    live_core: str, token: str, call_ids: list[int], tag_job: dict[str, Any]
) -> list[str]:
    """Every core response body the test reads: the tag job, each relay call record and the usage."""
    headers = {"Authorization": f"Bearer {token}"}
    texts = [json.dumps(tag_job)]
    for call_id in call_ids:
        record = httpx.get(
            f"{live_core}/jobs/{call_id}", headers=headers, timeout=HTTP_TIMEOUT_SECONDS
        )
        assert record.status_code == 200, record.text
        texts.append(record.text)
    usage = httpx.get(f"{live_core}/usage", headers=headers, timeout=HTTP_TIMEOUT_SECONDS)
    assert usage.status_code == 200, usage.text
    texts.append(usage.text)
    return texts


def _db_texts(db: Any) -> list[str]:
    """Every text value of the relay and usage tables, read row by row from the scratch database."""
    values: list[str] = []
    with db.connect() as conn:
        for table in LEAK_TABLES:
            columns = conn.execute(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = %s "
                "AND data_type IN ('text', 'character varying', 'json', 'jsonb')",
                (table,),
            ).fetchall()
            for (column,) in columns:
                rows = conn.execute(f'SELECT "{column}"::text FROM "{table}"').fetchall()
                values.extend(str(value) for (value,) in rows if value is not None)
    return values


def _assert_no_marker(
    live_core: str,
    db: Any,
    token: str,
    addon: KeyedAddon,
    tag_job: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The marker is in no core response body, no relay or usage DB row and no captured log line."""
    for text in _core_texts(live_core, token, addon.call_ids, tag_job):
        assert KEY_MARKER not in text, text
    for value in _db_texts(db):
        assert KEY_MARKER not in value, value
    assert KEY_MARKER not in caplog.text, caplog.text


def test_cloud_key_absent_from_core_after_answered_call(
    live_core: str,
    db: Any,
    enrolled: Any,
    cloud_only: None,
    running_worker: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    token = enrolled(USER, ADD_ON_LABEL)
    upstream_requests: list[RecordedRequest] = []
    with (
        fake_anthropic(upstream_requests) as anthropic_base,
        KeyedAddon(live_core, token, anthropic_base) as addon,
    ):
        done = _tag_job(live_core, token, LESSON_TEXT)
    assert done["status"] == "done", done
    assert addon.upstream_statuses == [HTTP_OK], addon.upstream_statuses
    # The key reached the fake host only: the add-on sent it, the core never saw it.
    assert [request.headers.get("x-api-key") for request in upstream_requests] == [KEY_MARKER]
    _assert_no_marker(live_core, db, token, addon, done, caplog)


def test_cloud_key_absent_from_core_after_failed_call(
    live_core: str,
    db: Any,
    enrolled: Any,
    cloud_only: None,
    running_worker: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    token = enrolled(USER, ADD_ON_LABEL)
    upstream_requests: list[RecordedRequest] = []
    with (
        fake_anthropic(upstream_requests, status=AUTH_FAILURE_STATUS) as anthropic_base,
        KeyedAddon(live_core, token, anthropic_base) as addon,
    ):
        failed = _tag_job(live_core, token, LESSON_TEXT)
    assert failed["status"] == "failed", failed
    assert addon.upstream_statuses == [AUTH_FAILURE_STATUS], addon.upstream_statuses
    assert [request.headers.get("x-api-key") for request in upstream_requests] == [KEY_MARKER]
    _assert_no_marker(live_core, db, token, addon, failed, caplog)
