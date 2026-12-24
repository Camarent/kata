"""Point to point: a tag job leaves the worker by the relay, the built add-on answers it from a loopback
model, and the job fails once that model is stopped (the worker has no fallback chain).

Live core on loopback, the worker's real loop, the built add-on in the browser harness and a stub model
on 127.0.0.1. The browser cases come from tests/browser/conftest.py (a missing browser skips that case).
"""

from __future__ import annotations

import time
from typing import Any

import httpx
import pytest

from browser.fake_local_model import CHAT_PATH, MODEL_NAME, MODELS_PATH
from browser.panel_page import open_panel, panel_url
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session
from browser.stub_core import stub_core
from kata_core.config import Config
from support.oidc import FAKE_PREFIX

WORKER_USER = "worker"

HTTP_TIMEOUT_SECONDS = 10.0
JOB_WAIT_SECONDS = 60.0
JOB_POLL_SECONDS = 0.2
PANEL_WAIT_SECONDS = 20
USER = "learner"
ADD_ON_LABEL = "e2e-add-on"
LOOPBACK = "127.0.0.1"
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
CHECK_SELECTOR = ".local-model-check"
STATUS_SELECTOR = ".local-model-status"
# The panel's status line for a stopped model: "Answers: no. " plus PROBE_OFFLINE_TEXT of the add-on's localModel.
OFFLINE_CHECK_TEXT = "Answers: no. local model server is offline"
# Storage key of the local model settings (extension/src/localModel.ts LOCAL_MODEL_KEY).
LOCAL_MODEL_KEY = "kata.localModel"
TABS_SELECTOR = "nav.tabs"
TAG_KIND = "tag"
LESSON_TEXT = "A ratio compares two quantities by dividing one by the other."
# The add-on's loopback model answers the tag with a topic.
RELAY_TOPIC = {"category": "Maths", "topic": "Ratios"}
MODEL_ROUTES: dict[str, Any] = {
    MODELS_PATH: {"data": [{"id": MODEL_NAME}]},
    CHAT_PATH: {
        "choices": [
            {
                "message": {
                    "role": "assistant",
                    "content": f"TAG: {RELAY_TOPIC['category']} | {RELAY_TOPIC['topic']}",
                }
            }
        ]
    },
}
TERMINAL_STATUSES = frozenset({"done", "failed"})


@pytest.fixture
def enrolled(cfg: Config, enrolled: Any) -> Any:
    """The shared `enrolled`, except the worker is a machine caller: the relay routes accept only that."""
    machine_sub = f"{cfg.get('oidc', 'machine_sub_prefix')}{WORKER_USER}"

    def _enrolled(name: str, label: str) -> str:
        if name == WORKER_USER:
            return f"{FAKE_PREFIX}{machine_sub}"
        return str(enrolled(name, label))

    return _enrolled


def _port_of(base: str) -> int:
    return int(base.rsplit(":", 1)[1])


def _open_add_on(
    driver: Any, browser_name: str, core_base: str, token: str, model_base: str
) -> None:
    """Load the panel with the local model settings and the signed-in session, so the relay loop runs."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    settings = {"host": LOOPBACK, "port": _port_of(model_base)}
    reply = driver.execute_async_script(SEED_SCRIPT, LOCAL_MODEL_KEY, settings)
    assert reply == {"ok": True}, reply
    seed_session(driver, core_base, token)
    for base in (core_base, model_base):
        grant_host_permission(driver, base)
    driver.get(panel_url(browser_name))
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))


def _tag_job(core_base: str, token: str) -> dict[str, Any]:
    """Enqueue one tag job for the token's user and wait until it is done or failed. Returns its status."""
    headers = {"Authorization": f"Bearer {token}"}
    enqueued = httpx.post(
        f"{core_base}/jobs",
        json={"payload": LESSON_TEXT, "kind": TAG_KIND},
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


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_tag_job_relayed_then_fails_when_model_stops(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    with stub_core(MODEL_ROUTES) as model_base:
        _open_add_on(driver, browser_name, live_core, token, model_base)
        relayed = _tag_job(live_core, token)
    # The add-on's loopback model answered the neutral call of the default local target.
    assert relayed["status"] == "done", relayed
    assert relayed["topic"]["label"] == RELAY_TOPIC["topic"], relayed

    # The model is stopped now, so the add-on reports a failure and the job fails: no fallback chain.
    failed = _tag_job(live_core, token)
    assert failed["status"] == "failed", failed

    # The panel shows the reason: its Check model reads the stopped model and renders the fixed offline text.
    driver.get(panel_url(browser_name))
    _check_model_in_panel(driver)
    assert _panel_text(driver, STATUS_SELECTOR) == OFFLINE_CHECK_TEXT, _panel_text(
        driver, STATUS_SELECTOR
    )


def _panel_text(driver: Any, selector: str) -> str:
    # Read in the page: the panel redraws its sections, so a held WebElement can go stale.
    return str(
        driver.execute_script(
            f"return (document.querySelector('{selector}') || {{}}).textContent || ''"
        )
    )


def _check_model_in_panel(driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))
    driver.find_element("css selector", SETTINGS_TAB_SELECTOR).click()
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{CHECK_SELECTOR}')"))
    driver.find_element("css selector", CHECK_SELECTOR).click()
    wait.until(lambda _d: OFFLINE_CHECK_TEXT in _panel_text(driver, STATUS_SELECTOR))
