"""Cloud relay: a tag job is answered by a Python fake add-on through the relay.cloud kind.

Live core on loopback and the worker's real loop. The fake add-on polls /relay/next?target=cloud&format=2
in a thread, the way the add-on does, reads the neutral request and answers with a neutral result. One
compat case keeps the old add-on: it polls /relay/next?kind=relay.cloud without format=2 and posts a raw
Anthropic Messages body as `answer` (core/kata_core/relay/compat.py normalises it).
"""

from __future__ import annotations

import json
import threading
import time
from typing import Any

import httpx
import pytest

from kata_core.config import Config
from kata_core.relay import service as relay_service
from support.oidc import FAKE_PREFIX, bearer_and_user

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
CLOUD_MODEL = "claude-e2e-cloud"
CLOUD_USAGE = {"input_tokens": 11, "output_tokens": 7}
RELAY_TOPIC = {"category": "Maths", "topic": "Ratios"}
TERMINAL_STATUSES = frozenset({"done", "failed"})
NO_CLOUD_KEY_CODE = "no_cloud_key"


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
    monkeypatch.setenv(TARGETS_TAG_ENV, CLOUD_TARGET)


def _messages_body(text: str) -> dict[str, Any]:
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


class FakeAddon:
    """The add-on's relay.cloud loop: leases each cloud call of the token's user and answers it with `body`.

    Records the request of each leased call and the HTTP status of each answer. Used as a context
    manager: the polling thread runs inside the `with` block and is joined on exit.
    """

    def __init__(
        self, core_base: str, token: str, body: dict[str, Any], *, compat: bool = False
    ) -> None:
        self._core = core_base
        self._token = token
        self._body = body
        # compat: poll the old way (?kind=, no format=2) and post the body as a raw `answer` text.
        self._compat = compat
        self.requests: list[str] = []
        self.answer_statuses: list[int] = []
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="e2e-fake-addon", daemon=True)

    def __enter__(self) -> FakeAddon:
        self._thread.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self._stop.set()
        self._thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
        assert not self._thread.is_alive(), "fake add-on thread did not stop"

    def _run(self) -> None:
        headers = {"Authorization": f"Bearer {self._token}"}
        with httpx.Client(
            base_url=self._core, headers=headers, timeout=HTTP_TIMEOUT_SECONDS
        ) as client:
            while not self._stop.is_set():
                self._serve_one(client)

    def _serve_one(self, client: httpx.Client) -> None:
        params: dict[str, Any] = (
            {"kind": CLOUD_KIND} if self._compat else {"target": CLOUD_TARGET, "format": 2}
        )
        polled = client.get("/relay/next", params=params)
        if polled.status_code == 204:
            self._stop.wait(ADD_ON_POLL_SECONDS)
            return
        call = polled.json()
        self.requests.append(call["request"])
        answer = {"answer": json.dumps(self._body)} if self._compat else {"result": self._body}
        answered = client.post(
            f"/relay/{call['id']}/result",
            params={"lease_expires_at": call["lease_expires_at"]},
            json=answer,
        )
        self.answer_statuses.append(answered.status_code)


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


def _read_usage(core_base: str, token: str) -> dict[str, Any]:
    """GET /usage of the token's user: server-key totals and the add-on rows of today."""
    response = httpx.get(
        f"{core_base}/usage",
        headers={"Authorization": f"Bearer {token}"},
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_cloud_call_answered_by_addon_and_usage_recorded(
    live_core: str,
    enrolled: Any,
    cloud_only: None,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    before = _read_usage(live_core, token)
    with FakeAddon(live_core, token, _messages_body(json.dumps(RELAY_TOPIC))) as addon:
        done = _tag_job(live_core, token, LESSON_TEXT)
    assert done["status"] == "done", done
    assert done["topic"]["label"] == RELAY_TOPIC["topic"], done
    assert len(addon.requests) == 1
    # The leased request is the neutral one for the cloud target: no Messages body in the poll.
    leased = json.loads(addon.requests[0])
    assert leased["target"] == CLOUD_TARGET, leased
    assert addon.answer_statuses == [204]
    after = _read_usage(live_core, token)
    assert after["micro_usd"] == before["micro_usd"], after
    assert after["addon"] == [
        {
            "model": CLOUD_MODEL,
            "input_tokens": CLOUD_USAGE["input_tokens"],
            "output_tokens": CLOUD_USAGE["output_tokens"],
            "cache_creation_input_tokens": 0,
            "cache_read_input_tokens": 0,
            "calls": 1,
        }
    ], after


def test_old_addon_polling_kind_without_format_still_answers(
    live_core: str,
    enrolled: Any,
    cloud_only: None,
    running_worker: Any,
) -> None:
    """The old-client compat e2e: ?kind= poll without format=2, a Messages request body, a raw `answer`."""
    token = enrolled(USER, ADD_ON_LABEL)
    messages = {
        "content": [{"type": "text", "text": json.dumps(RELAY_TOPIC)}],
        "usage": CLOUD_USAGE,
    }
    with FakeAddon(live_core, token, messages, compat=True) as addon:
        done = _tag_job(live_core, token, LESSON_TEXT)
    assert done["status"] == "done", done
    assert done["topic"]["label"] == RELAY_TOPIC["topic"], done
    assert addon.answer_statuses == [204]
    # The old add-on reads a Messages body: it has `messages`, and no neutral `target` field.
    leased = json.loads(addon.requests[0])
    assert "messages" in leased and "target" not in leased, leased


def test_no_addon_poll_gives_no_cloud_key_error(
    live_core: str,
    enrolled: Any,
    cloud_only: None,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    failed = _tag_job(live_core, token, LESSON_TEXT)
    assert failed["status"] == "failed", failed
    assert failed["output"] == {
        "error": NO_CLOUD_KEY_CODE,
        "detail": [{"provider": CLOUD_TARGET, "outcome": NO_CLOUD_KEY_CODE}],
    }, failed


def test_poll_without_kind_never_leases_a_cloud_call(
    live_core: str,
    db: Any,
    enrolled: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    machine = enrolled(WORKER_USER, WORKER_LABEL)
    user_id, _headers = bearer_and_user(db, USER)
    queued = httpx.post(
        f"{live_core}/relay/calls",
        json={"user_id": user_id, "request": "{}", "kind": CLOUD_KIND},
        headers={"Authorization": f"Bearer {machine}"},
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert queued.status_code == 200, queued.text
    headers = {"Authorization": f"Bearer {token}"}
    # An add-on that does not send kind polls relay.chat only: the cloud call stays queued.
    old = httpx.get(f"{live_core}/relay/next", headers=headers, timeout=HTTP_TIMEOUT_SECONDS)
    assert old.status_code == 204, old.text
    current = httpx.get(
        f"{live_core}/relay/next",
        params={"kind": CLOUD_KIND},
        headers=headers,
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert current.status_code == 200, current.text
    assert current.json()["id"] == queued.json()["id"], current.text
