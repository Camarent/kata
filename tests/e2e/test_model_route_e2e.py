"""Model route, end to end: a live core and the real worker, with a fake add-on that answers from a script.

`[models] local_enabled` is off (KATA_MODELS_LOCAL_ENABLED), so every task class routes to the cloud alone.
The fake add-on leases each cloud call over loopback and answers it with one scripted reply. It calls no model
and no network. The worker reads the add-on as present after its first poll.
"""

from __future__ import annotations

import os
import threading
import time
from typing import Any

import httpx
import pytest
from kata_core.config import Config, load_config
from kata_core.relay import service as relay_service
from support.oidc import FAKE_PREFIX

WORKER_USER = "worker"
USER = "learner"
ADD_ON_LABEL = "e2e-route-add-on"
LESSON_TEXT = "A ratio compares two quantities by dividing one by the other."
RELAY_TOPIC = {"category": "Maths", "topic": "Ratios"}
TAG_KIND = "tag"
CLOUD_TARGET = "cloud"
LOCAL_ENABLED_ENV = "KATA_MODELS_LOCAL_ENABLED"
LOCAL_TIER = "kata-l"
LOW_TIER = "low"
LOW_MODEL = "claude-haiku-5-5"
CLOUD_USAGE = {"input_tokens": 11, "output_tokens": 7}
ALL_FAILED = "all_failed"
FALLBACK_ATTEMPTS = [
    {"tier": LOCAL_TIER, "reason": "local_unreachable"},
    {"tier": LOW_TIER, "reason": "cloud_error"},
]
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


def _result_reply() -> tuple[str, dict[str, Any]]:
    """A contract v2 neutral result of the cloud engine: the topic answer, with usage of the low tier's model."""
    usage = {**CLOUD_USAGE, "model": LOW_MODEL}
    tag = f"TAG: {RELAY_TOPIC['category']} | {RELAY_TOPIC['topic']}"
    result = {"v": 2, "engine": "cloud", "text": tag, "usage": usage}
    return ("result", {"result": result})


def _fail_reply(attempts: list[dict[str, str]], reason: str) -> tuple[str, dict[str, Any]]:
    """A failure of the leased call with its per-tier attempts."""
    return ("fail", {"reason": reason, "attempts": attempts})


class ScriptedAddon:
    """The add-on's cloud relay loop: leases each cloud call and answers it with the scripted `reply`.

    `reply` is (endpoint, body): "result" posts the body as the answer, "fail" posts it as the failure. Each
    leased call is recorded in `leased`. Used as a context manager: the polling thread is joined on exit.
    """

    def __init__(self, core_base: str, token: str, reply: tuple[str, dict[str, Any]]) -> None:
        self._core = core_base
        self._token = token
        self._endpoint, self._body = reply
        self.leased: list[dict[str, Any]] = []
        self._stop = threading.Event()
        self._failure: BaseException | None = None
        self._thread = threading.Thread(target=self._run, name="e2e-route-add-on", daemon=True)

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
        polled = client.get("/relay/next", params={"target": CLOUD_TARGET, "format": 2})
        if polled.status_code == 204:
            self._stop.wait(ADD_ON_POLL_SECONDS)
            return
        call = polled.json()
        self.leased.append(call)
        answered = client.post(
            f"/relay/{call['id']}/{self._endpoint}",
            params={"lease_expires_at": call["lease_expires_at"]},
            json=self._body,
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


def test_local_disabled_leases_cloud_route(
    live_core: str,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    with ScriptedAddon(live_core, token, _result_reply()) as addon:
        done = _tag_job(live_core, token, LESSON_TEXT)

    assert done["status"] == "done", done
    assert len(addon.leased) == 1, addon.leased
    leased = addon.leased[0]
    assert leased["target"] == CLOUD_TARGET, leased
    assert [entry["tier"] for entry in leased["route"]["entries"]] == [LOW_TIER], leased["route"]
    assert leased["route"]["level"] == "quick", leased["route"]
    assert "model" not in leased["route"]["entries"][0], leased["route"]


def test_fallback_reason_reaches_job(
    live_core: str,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    with ScriptedAddon(live_core, token, _fail_reply(FALLBACK_ATTEMPTS, ALL_FAILED)) as addon:
        failed = _tag_job(live_core, token, LESSON_TEXT)

    assert failed["status"] == "failed", failed
    assert failed["output"]["error"] == ALL_FAILED, failed
    assert len(addon.leased) == 1, addon.leased
    call = httpx.get(
        f"{live_core}/jobs/{addon.leased[0]['id']}",
        headers={"Authorization": f"Bearer {token}"},
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert call.status_code == 200, call.text
    assert call.json()["output"]["reason"] == ALL_FAILED, call.json()
    assert call.json()["output"]["attempts"] == FALLBACK_ATTEMPTS, call.json()


def test_cloud_usage_in_deep_health(
    live_core: str,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    with ScriptedAddon(live_core, token, _result_reply()) as addon:
        done = _tag_job(live_core, token, LESSON_TEXT)
    assert done["status"] == "done", done
    assert len(addon.leased) == 1, addon.leased

    health = httpx.get(f"{live_core}/v1/health/deep", timeout=HTTP_TIMEOUT_SECONDS)

    assert health.status_code == 200, health.text
    assert health.json()["cloud_usage"][LOW_TIER] == {"over_soft_limit": False}, health.json()
