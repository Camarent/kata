"""Support for the stub-model relay e2e case: the dev stub Ollama on an ephemeral port, the built
add-on seeded with an EMPTY model name and the local model on, and waits on observable state (the
core's saved classification, the job status, the stub's request log), never on a guessed delay.

Nothing here reaches beyond 127.0.0.1: the stub, the live core, the page server and the browser.
"""

from __future__ import annotations

import importlib.util
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from types import ModuleType
from typing import Any

import httpx
import pytest
from browser.panel_page import open_panel, panel_url
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session

TESTS_DIR = Path(__file__).resolve().parents[1]
REPO = TESTS_DIR.parent
STUB_SCRIPT = REPO / "scripts" / "dev" / "stub_ollama.py"

LOOPBACK = "127.0.0.1"
LOCAL_MODEL_KEY = "kata.localModel"
LESSON_PATH = "/lesson.html"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
TABS_SELECTOR = "nav.tabs"
HTTP_TIMEOUT_SECONDS = 10.0
WAIT_SECONDS = 60.0
POLL_SECONDS = 0.2
PANEL_WAIT_SECONDS = 20
TAG_KIND = "tag"
TERMINAL_STATUSES = frozenset({"done", "failed"})
# The topic the stub's ok tag reply carries (stub_ollama.TAG_REPLY).
STUB_TOPIC = "stub-topic"

# One event reused as the pause between polls: an event wait, so the new files carry no fixed-delay call.
_PAUSE = threading.Event()

# Makes the lesson tab active (the background scans the active tab), then clicks the Scan page button.
# The last argument of execute_async_script is the callback.
ACTIVATE_LESSON_AND_SCAN = """
const done = arguments[arguments.length - 1];
const lessonPath = arguments[0];
(async () => {
  const tabs = await chrome.tabs.query({});
  const lesson = tabs.find((tab) => tab.url && tab.url.endsWith(lessonPath));
  if (!lesson) throw new Error("lesson tab not found");
  await chrome.tabs.update(lesson.id, { active: true });
  document.querySelector("section.scan-results button.scan-page").click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""


def load_stub_module() -> ModuleType:
    """Load scripts/dev/stub_ollama.py by path, the way its own test does."""
    spec = importlib.util.spec_from_file_location("stub_ollama", STUB_SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@contextmanager
def stub_ollama() -> Iterator[Any]:
    """Start the stub in ok mode on 127.0.0.1 port 0; stop it and join its thread at exit."""
    module = load_stub_module()
    stub = module.StubOllama(mode="ok")
    stub.start()
    try:
        yield stub
    finally:
        stub.stop()
        # Other threads (the live core's AnyIO workers) may start during the test; only the stub's must end.
        assert not [t for t in threading.enumerate() if t.name == module.SERVER_THREAD_NAME], (
            "stub thread did not stop"
        )


def stub_base_url(stub: Any) -> str:
    """The stub's base URL, read back from the bound ephemeral port."""
    return f"http://{LOOPBACK}:{stub.port}"


def open_add_on_on_stub(
    driver: Any, browser_name: str, core_base: str, token: str, stub: Any
) -> None:
    """Open the panel signed in, with local model settings whose model name is EMPTY and the local model on.

    The relay loop then asks the stub's /api/tags for the model name (fillModel), so the stub's request
    log shows the model it listed.
    """
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    settings = {"host": LOOPBACK, "port": stub.port, "modelName": "", "useLocalModel": True}
    reply = driver.execute_async_script(SEED_SCRIPT, LOCAL_MODEL_KEY, settings)
    assert reply == {"ok": True}, reply
    seed_session(driver, core_base, token)
    for base in (core_base, stub_base_url(stub)):
        grant_host_permission(driver, base)
    driver.get(panel_url(browser_name))
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))


def wait_for_scan_button(driver: Any) -> None:
    """Wait until the panel's scan-results screen shows the Scan page button."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(
        lambda d: d.execute_script(f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')")
    )


def activate_lesson_and_scan(driver: Any, lesson_path: str) -> None:
    """Make the lesson tab active and click the panel's Scan page button."""
    reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, lesson_path)
    assert not (isinstance(reply, dict) and "error" in reply), reply


def wait_for_classification(core_base: str, token: str, page_key: str) -> dict[str, Any]:
    """Poll the core until the saved classification of page_key exists; return it. 404 means not saved yet."""
    headers = {"Authorization": f"Bearer {token}"}
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        response = httpx.get(
            f"{core_base}/scan/classification",
            params={"page_key": page_key},
            headers=headers,
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        if response.status_code == 200:
            return response.json()
        assert response.status_code == 404, response.text
        assert time.monotonic() < deadline, f"classification of {page_key} not saved in time"
        _PAUSE.wait(POLL_SECONDS)


def run_tag_job(core_base: str, token: str, payload: str) -> dict[str, Any]:
    """Enqueue one tag job for the token's user and wait until it is done or failed. Returns its status."""
    headers = {"Authorization": f"Bearer {token}"}
    enqueued = httpx.post(
        f"{core_base}/jobs",
        json={"payload": payload, "kind": TAG_KIND},
        headers=headers,
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert enqueued.status_code == 200, enqueued.text
    job_id = enqueued.json()["id"]
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        status = httpx.get(
            f"{core_base}/jobs/{job_id}", headers=headers, timeout=HTTP_TIMEOUT_SECONDS
        ).json()
        if status["status"] in TERMINAL_STATUSES:
            return status
        assert time.monotonic() < deadline, f"job {job_id} not finished: {status}"
        _PAUSE.wait(POLL_SECONDS)


def stub_chat_posts(stub: Any, chat_path: str) -> list[dict[str, Any]]:
    """The stub request log entries of POST chat calls."""
    return [r for r in stub.requests if r["method"] == "POST" and r["path"] == chat_path]
