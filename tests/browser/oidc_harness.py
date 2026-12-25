"""Harness for the OIDC sign-in browser test: a fake IdP, a real core that trusts it, and a hook that
answers chrome.identity inside the extension's background worker.

Fixtures (`fake_idp`, `oidc_core`) are imported by the test module. The core uses the scratch
database fixtures of tests/core/conftest.py, loaded by path under a unique module name as
tests/e2e/conftest.py does, so this test needs Postgres (KATA_CONFIG), like every core test.

Sign-in runs in the background worker, where chrome.identity.launchWebAuthFlow would open a real
browser window. Chrome lets a test reach that worker over CDP, so `install_identity_stub` replaces the
two identity calls there: the redirect URL points at the fake IdP, and the web-auth flow fetches the
authorize URL, follows the redirect and returns the final URL (with the code). Nothing leaves loopback.
"""

from __future__ import annotations

import base64
import importlib.util
import json
import os
import sys
import threading
import time
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
import uvicorn
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn
from kata_core.config import Config

TESTS_DIR = Path(__file__).resolve().parents[1]
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from support import scratch_db  # noqa: E402 - sys.path set above
from support.fake_idp import FakeIdp  # noqa: E402 - sys.path set above

from browser.panel_page import PANEL_INPUT_SELECTOR  # noqa: E402 - tests/ on sys.path above
from browser.signed_in import grant_host_permission  # noqa: E402 - tests/ on sys.path above

CORE_CONFTEST = TESTS_DIR / "core" / "conftest.py"
EXAMPLE_CONFIG = TESTS_DIR.parent / "config" / "kata.example.toml"
# Same values as `scripts/dev/pg.sh env` (the shared dev Postgres, trust auth); used only when unset.
DEV_DB_ENV = {
    "KATA_CONFIG": str(EXAMPLE_CONFIG),
    "KATA_DATABASE_PORT": "54329",
    "KATA_DATABASE_PASSWORD": "unused-with-trust-auth",
}
IDP_AUDIENCE = "kata-browser-test"
SERVER_START_TIMEOUT_SECONDS = 10.0
THREAD_JOIN_TIMEOUT_SECONDS = 10.0
CDP_TIMEOUT_SECONDS = 20
WORKER_WAIT_SECONDS = 10.0
SCRIPT_TIMEOUT_SECONDS = 20
# The path the fake IdP serves for the redirect target; it answers 404, the code is in the URL.
REDIRECT_PATH = "/done"
WORKER_SCRIPT_SUFFIX = "/background.js"
SIGNIN_SUBMIT_SELECTOR = "form.signin wa-button"

_spec = importlib.util.spec_from_file_location("kata_browser_core_conftest", CORE_CONFTEST)
assert _spec is not None and _spec.loader is not None
_core_conftest = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = _core_conftest
_spec.loader.exec_module(_core_conftest)

# Re-exported so pytest registers the core database fixtures for the browser test.
cfg = _core_conftest.cfg
db = _core_conftest.db


@pytest.fixture(scope="session", autouse=True)
def dev_db_env() -> Iterator[None]:
    """Fill the database env the core reads (KATA_CONFIG, port, password) when unset. Test modules re-export it."""
    with pytest.MonkeyPatch.context() as mp:
        for name, value in DEV_DB_ENV.items():
            if not os.environ.get(name):
                mp.setenv(name, value)
        yield
        # Dropped here, while the env still names the database: the session hook runs after it is restored.
        template = scratch_db.template_config()
        if template is not None:
            scratch_db.drop_template_database(template)


# Replaces the identity calls in the worker. The authorize URLs it was asked to open are kept in
# globalThis.kataAuthorizeUrls so the test can read them back.
STUB_EXPRESSION = """
(() => {
  const issuer = %s;
  globalThis.kataAuthorizeUrls = [];
  chrome.identity.getRedirectURL = () => issuer + %s;
  chrome.identity.launchWebAuthFlow = async ({ url }) => {
    globalThis.kataAuthorizeUrls.push(url);
    const res = await fetch(url, { redirect: "follow" });
    return res.url;
  };
  return true;
})()
"""
READ_AUTHORIZE_URLS = "JSON.stringify(globalThis.kataAuthorizeUrls || [])"

STORAGE_GET_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.get(arguments[0]).then((all) => done(all[arguments[0]] ?? null));
"""
STORAGE_SET_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.set({ [arguments[0]]: arguments[1] }).then(() => done(true));
"""
SEND_MESSAGE_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.runtime.sendMessage(arguments[0]).then(done, (err) => done({ ok: false, error: String(err) }));
"""
# Makes the fixture tab active, then clicks the panel element `selector` (the arguments are the page path
# and the selector). The last argument of execute_async_script is the callback.
ACTIVATE_PAGE_AND_CLICK = """
const done = arguments[arguments.length - 1];
const [pagePath, selector] = arguments;
(async () => {
  const tabs = await chrome.tabs.query({});
  const page = tabs.find((tab) => tab.url && tab.url.endsWith(pagePath));
  if (!page) throw new Error("scan page tab not found");
  await chrome.tabs.update(page.id, { active: true });
  const node = document.querySelector(selector);
  if (!node) throw new Error(`no element ${selector}`);
  node.click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""


@pytest.fixture
def fake_idp() -> Iterator[FakeIdp]:
    """The fake identity provider on loopback; stopped at teardown."""
    idp = FakeIdp(audience=IDP_AUDIENCE).start()
    try:
        yield idp
    finally:
        idp.stop()


@pytest.fixture
def oidc_core(cfg: Config, db: _core_conftest.ScratchDatabase, fake_idp: FakeIdp) -> Iterator[str]:
    """A real core (real OIDC validator) trusting `fake_idp`, on the scratch database. Yields its base URL."""
    sections = {key: dict(value) for key, value in cfg.sections.items()}
    sections["oidc"].update(fake_idp.config())
    # Deep health connects from the config: the panel shows "Server down" unless it names the scratch database.
    sections["database"]["name"] = db.name
    app = create_app(Config(sections=sections))

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        # Autocommit, as in tests/e2e/conftest.py: the yield dependency commits only after the response
        # is sent, so a worker's next request (poll of the relay call it just queued) could miss the row.
        with db.connect(autocommit=True) as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, name="browser-oidc-core", daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + SERVER_START_TIMEOUT_SECONDS
        while not server.started:
            if not thread.is_alive() or time.monotonic() > deadline:
                pytest.fail("core did not start")
            time.sleep(0.01)
        port = server.servers[0].sockets[0].getsockname()[1]
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
        assert not thread.is_alive(), "core thread did not stop"


class _Cdp:
    """One CDP websocket to the browser, with request ids; closes with `close`."""

    def __init__(self, driver: Any) -> None:
        import websocket

        debugger = driver.capabilities["goog:chromeOptions"]["debuggerAddress"]
        with urllib.request.urlopen(
            f"http://{debugger}/json/version", timeout=CDP_TIMEOUT_SECONDS
        ) as resp:
            ws_url = json.load(resp)["webSocketDebuggerUrl"]
        self._conn = websocket.create_connection(ws_url, timeout=CDP_TIMEOUT_SECONDS)
        self._next_id = 0

    def send(self, method: str, params: dict[str, Any], session: str | None = None) -> int:
        """Send one request without waiting for its reply; return its id."""
        self._next_id += 1
        message: dict[str, Any] = {"id": self._next_id, "method": method, "params": params}
        if session is not None:
            message["sessionId"] = session
        self._conn.send(json.dumps(message))
        return self._next_id

    def receive(self) -> dict[str, Any]:
        """The next reply or event of the socket."""
        message: dict[str, Any] = json.loads(self._conn.recv())
        return message

    def call(
        self, method: str, params: dict[str, Any], session: str | None = None
    ) -> dict[str, Any]:
        sent = self.send(method, params, session)
        while True:
            reply = self.receive()
            if reply.get("id") == sent:
                if "error" in reply:
                    raise RuntimeError(f"{method} failed: {reply['error']}")
                result: dict[str, Any] = reply["result"]
                return result

    def close(self) -> None:
        self._conn.close()


def open_served_page(driver: Any, url: str, html: str) -> None:
    """Navigate the current Chrome tab to `url` and answer its requests with `html`, never the network.

    For pages that must have an https address. Every request to the origin of `url` is answered here
    while the page loads; `html` must name its own icon (a data: link) so none follows later.
    """
    cdp = _Cdp(driver)
    try:
        session = cdp.call(
            "Target.attachToTarget", {"targetId": driver.current_window_handle, "flatten": True}
        )["sessionId"]
        origin = "/".join(url.split("/")[:3])
        cdp.call("Fetch.enable", {"patterns": [{"urlPattern": f"{origin}/*"}]}, session)
        navigate = cdp.send("Page.navigate", {"url": url}, session)
        body = base64.b64encode(html.encode("utf-8")).decode("ascii")
        while True:
            event = cdp.receive()
            if event.get("id") == navigate:
                break
            if event.get("method") != "Fetch.requestPaused":
                continue
            cdp.send(
                "Fetch.fulfillRequest",
                {
                    "requestId": event["params"]["requestId"],
                    "responseCode": 200,
                    "responseHeaders": [{"name": "Content-Type", "value": "text/html"}],
                    "body": body,
                },
                session,
            )
        cdp.call("Fetch.disable", {}, session)
    finally:
        cdp.close()


def _worker_target(cdp: _Cdp) -> str:
    """The target id of the extension's background service worker; waits while it starts."""
    deadline = time.monotonic() + WORKER_WAIT_SECONDS
    while time.monotonic() < deadline:
        for info in cdp.call("Target.getTargets", {})["targetInfos"]:
            if info["type"] == "service_worker" and info["url"].endswith(WORKER_SCRIPT_SUFFIX):
                target_id: str = info["targetId"]
                return target_id
        time.sleep(0.2)
    pytest.fail("the extension background worker did not appear")


def evaluate_in_worker(driver: Any, expression: str) -> Any:
    """Run a JS expression in the extension's background worker over CDP; return its value."""
    cdp = _Cdp(driver)
    try:
        target = _worker_target(cdp)
        session = cdp.call("Target.attachToTarget", {"targetId": target, "flatten": True})[
            "sessionId"
        ]
        result = cdp.call(
            "Runtime.evaluate",
            {"expression": expression, "returnByValue": True, "awaitPromise": True},
            session,
        )
    finally:
        cdp.close()
    if "exceptionDetails" in result:
        raise RuntimeError(f"worker script failed: {result['exceptionDetails']}")
    return result["result"].get("value")


def install_identity_stub(driver: Any, issuer: str) -> None:
    """Answer chrome.identity in the worker from the fake IdP at `issuer` (no browser window)."""
    stub = STUB_EXPRESSION % (json.dumps(issuer), json.dumps(REDIRECT_PATH))
    assert evaluate_in_worker(driver, stub) is True


def sign_in_panel(driver: Any, core: str, issuer: str) -> None:
    """Grant the core host, stub chrome.identity for `issuer`, and submit the core URL `core` in the panel.

    Returns before the panel shows its tabs: the caller waits for them.
    """
    grant_host_permission(driver, core)
    install_identity_stub(driver, issuer)
    host = driver.find_element("css selector", PANEL_INPUT_SELECTOR)
    server = host.shadow_root.find_element("css selector", "input")
    server.clear()
    server.send_keys(core)
    driver.find_element("css selector", SIGNIN_SUBMIT_SELECTOR).click()


def authorize_urls(driver: Any) -> list[str]:
    """The authorize URLs the worker passed to launchWebAuthFlow, in order."""
    urls: list[str] = json.loads(evaluate_in_worker(driver, READ_AUTHORIZE_URLS))
    return urls


def storage_get(driver: Any, key: str) -> Any:
    """One chrome.storage.local value read from an extension page; None when absent."""
    driver.set_script_timeout(SCRIPT_TIMEOUT_SECONDS)
    return driver.execute_async_script(STORAGE_GET_SCRIPT, key)


def storage_set(driver: Any, key: str, value: Any) -> None:
    """Write one chrome.storage.local value from an extension page."""
    driver.set_script_timeout(SCRIPT_TIMEOUT_SECONDS)
    driver.execute_async_script(STORAGE_SET_SCRIPT, key, value)


def send_panel_message(driver: Any, message: dict[str, Any]) -> Any:
    """Send one panel message to the background from the panel page; return its reply."""
    driver.set_script_timeout(SCRIPT_TIMEOUT_SECONDS)
    return driver.execute_async_script(SEND_MESSAGE_SCRIPT, message)
