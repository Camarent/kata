"""Exam-mode model fallback with the live core, the worker and the dev stub Ollama, in a real browser.

The built add-on does the send. The test starts a core session, stores it as the add-on's exam flag, loads a
page of the stub site in the browser that no exam rule reads. The content script then sends
`examMode:pageText` (examModePageText.ts, content.ts), the background posts it to the core, and the local
model answers, not the cloud.

Entry point reached: the page route `post_page` in exam_mode.py (the add-on's background posts the text). With
`[targets] exam_analyse` on the local model, the core queues the page on the analysis
lane (queued true): nothing rule-matched it, so the model fallback reads it. The worker leases the page item
(`handle_page` in exam_mode_extract.py), the stub answers the page prompt with one question, `_page_output`
turns that into a pending signal and an analyse item, and `handle_item` in exam_mode_analyse.py sends the
question to the stub again. The session is then ended and its proposals hold the stub's concept.

The fallback case is the one where the local model answers: the page is not sent to the cloud. A stub
answer that is an error leaves no analyse call and no proposal, so the test fails.

Waits are on observable state only: the stub's request log, the session proposals. No timer fires a step.
"""

from __future__ import annotations

import os
import threading
import time
from typing import Any

import httpx
import pytest
from browser.fake_local_model import CHAT_PATH
from browser.signed_in import grant_host_permission
from kata_core.config import Config, load_config

from e2e.relay_stub_support import open_add_on_on_stub, stub_chat_posts, stub_ollama

LOCAL_ENABLED_ENV = "KATA_MODELS_LOCAL_ENABLED"
USER = "learner"
ADD_ON_LABEL = "e2e-add-on"
SITE_HOST = "exam.example.test"
# A static page on the stub site that no exam rule reads (tests/browser/pages/sample.html).
UNREADABLE_PATH = "/sample.html"
EXAM_FLAG_KEY = "kata.examMode"
IDLE_TIMEOUT_SECONDS = 3600
SEED_FLAG_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.set({ [arguments[0]]: arguments[1] })
  .then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
STUB_CONCEPT = "stub-concept"
# One page call and one analyse call for the one question the stub's page reply holds.
EXPECTED_CHAT_POSTS = 2
HTTP_TIMEOUT_SECONDS = 10.0
WAIT_SECONDS = 60.0
POLL_SECONDS = 0.05
_PAUSE = threading.Event()


@pytest.fixture
def cfg(cfg: Config, monkeypatch: pytest.MonkeyPatch) -> Config:
    """The shared `cfg` with local tiers on, so the exam route holds the local model. The env var also reaches the worker."""
    monkeypatch.setenv(LOCAL_ENABLED_ENV, "true")
    return load_config(env=os.environ)


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _wait_for_chat_posts(stub: Any, count: int) -> None:
    """Wait until the stub's request log holds exactly `count` chat POSTs; fail with the log otherwise.

    Exact equality: a call beyond `count` fails the wait, so a double call is not passed over.
    """
    deadline = time.monotonic() + WAIT_SECONDS
    while len(stub_chat_posts(stub, CHAT_PATH)) != count:
        assert time.monotonic() < deadline, (
            f"stub did not get exactly {count} chat calls: {stub.requests}"
        )
        _PAUSE.wait(POLL_SECONDS)


def _proposals_when_settled(core_base: str, token: str, session_id: int) -> list[dict[str, Any]]:
    """Read the closed session's proposals; the stub's concept must be among them before the deadline."""
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        response = httpx.get(
            f"{core_base}/exam-mode/sessions/{session_id}/proposals",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert response.status_code == 200, response.text
        proposals: list[dict[str, Any]] = response.json()
        if any(p.get("name") == STUB_CONCEPT for p in proposals):
            return proposals
        assert time.monotonic() < deadline, f"no proposal for {STUB_CONCEPT}: {proposals}"
        _PAUSE.wait(POLL_SECONDS)


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_exam_page_model_fallback_reaches_local_model(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    running_worker: Any,
    page_server: str,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    with stub_ollama() as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        started = httpx.post(
            f"{live_core}/exam-mode/sessions",
            json={"site_host": SITE_HOST},
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert started.status_code == 200, started.text
        session_id = int(started.json()["id"])
        now_ms = int(time.time() * 1000)
        flag = {
            "sessionId": str(session_id),
            "startedAt": now_ms,
            "lastActivityAt": now_ms,
            "idleTimeoutSeconds": IDLE_TIMEOUT_SECONDS,
        }
        seeded = driver.execute_async_script(SEED_FLAG_SCRIPT, EXAM_FLAG_KEY, flag)
        assert seeded == {"ok": True}, seeded
        # The content script runs on the granted stub site, finds no rule that reads the page and sends its text.
        grant_host_permission(driver, page_server)
        # A second tab: the first tab keeps the add-on panel open, which serves the local model calls.
        driver.switch_to.new_window("tab")
        driver.get(f"{page_server}{UNREADABLE_PATH}")
        # Page call and analyse call both reached the stub: the model fallback read the page.
        _wait_for_chat_posts(stub, EXPECTED_CHAT_POSTS)
        ended = httpx.post(
            f"{live_core}/exam-mode/sessions/{session_id}/end",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert ended.status_code == 200, ended.text
        proposals = _proposals_when_settled(live_core, token, session_id)
        # Checked after the proposals settled, so a call that landed late still counts.
        assert len(stub_chat_posts(stub, CHAT_PATH)) == EXPECTED_CHAT_POSTS, stub.requests
    assert any(p.get("name") == STUB_CONCEPT for p in proposals), proposals
