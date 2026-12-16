"""Spike: a MV3 background script reaches a loopback model server with only a loopback host permission.

The panel stays closed: nothing opens sidepanel.html. The driver fixture loads each browser's extension
copy with http://127.0.0.1/* as its only host permission (conftest.py). Chrome: the test evaluates the
model calls in the background service worker over the browser's CDP socket. Firefox: the background is an
event page, so the test opens its hidden background page (moz-extension://<uuid>/_generated_background_page.html,
not the panel) in a tab and runs the calls there. Both then read what the fake model server received.

Limit, Firefox only: the manifest grant is not pinned there. Firefox's default origins (http://*/* and
https://*/*, shown by permissions.getAll with no manifest entry) already cover loopback, so a copy without
the manifest entry still reads granted and the granted case cannot fail on a missing entry. Chrome is pinned:
without the manifest entry its grant probe reads False.
Findings are in docs/research/addon-local-model-spike.md.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from browser.conftest import FIREFOX_EXTENSION_UUID
from browser.panel_page import panel_url

CDP_TIMEOUT_SECONDS = 20
# Under gate load (parallel xdist workers, npm builds, pytest) the service worker can take far longer
# than one CDP timeout to register as a target after Extensions.loadUnpacked, so worker startup gets
# its own, longer deadline.
WORKER_START_TIMEOUT_SECONDS = 90
CDP_ATTEMPTS = 3
WORKER_POLL_SECONDS = 0.5
MODEL_ID = "spike-model"
REPLY_TEXT = "spike ok"
FIREFOX_BACKGROUND_PATH = "/_generated_background_page.html"
# The model calls both browsers run in the background context. __BASE__ is replaced with the JSON-quoted
# fake server URL. The Chrome variant is a promise the CDP evaluate awaits; the Firefox variant reports
# through the execute_async_script callback.
# Asks the browser whether the loopback origin is granted to the background context right now.
PERMISSION_CHECK_JS = (
    '(typeof browser !== "undefined" ? browser : chrome)'
    '.permissions.contains({ origins: ["http://127.0.0.1/*"] })'
)
CALLS_BODY_JS = """
    const models = await (await fetch(base + "/v1/models")).json();
    const chat = await (await fetch(base + "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: models.data[0].id, messages: [{ role: "user", content: "ping" }] }),
    })).json();
    return { models: models.data.map((m) => m.id), reply: chat.choices[0].message.content };
"""
# Runs in the Chrome background service worker; resolves to the grant state and the outcome of the calls.
LOOPBACK_CALLS_JS = (
    (
        """(async () => {
  const base = __BASE__;
  const granted = await __PERM__;
  try {
    return { granted, ...(await (async () => { __BODY__ })()) };
  } catch (err) {
    return { granted, error: String(err) };
  }
})()"""
    )
    .replace("__PERM__", PERMISSION_CHECK_JS)
    .replace("__BODY__", CALLS_BODY_JS)
)
# Runs in the Firefox background page tab through execute_async_script.
FIREFOX_CALLS_JS = (
    (
        """
const done = arguments[arguments.length - 1];
(async () => {
  const base = __BASE__;
  const granted = await __PERM__;
  try {
    done({ granted, ...(await (async () => { __BODY__ })()) });
  } catch (err) {
    done({ granted, error: String(err) });
  }
})().catch((err) => done({ error: String(err) }));
"""
    )
    .replace("__PERM__", PERMISSION_CHECK_JS)
    .replace("__BODY__", CALLS_BODY_JS)
)


@dataclass(frozen=True, slots=True)
class SeenRequest:
    """One request the fake model server received: method, path, Origin header (None when absent), body."""

    method: str
    path: str
    origin: str | None
    body: bytes


@dataclass(frozen=True, slots=True)
class FakeModel:
    """The fake loopback model server: its base URL and the requests it received, in order."""

    url: str
    seen: list[SeenRequest]


class _Cdp:
    """A CDP websocket to the browser: one call sends a command and waits for its reply by id."""

    def __init__(self, ws_url: str) -> None:
        import websocket

        self._conn = websocket.create_connection(ws_url, timeout=CDP_TIMEOUT_SECONDS)
        self._next_id = 0
        # Events that arrive while call() waits for its reply; recv() hands them out first.
        self._events: list[dict[str, Any]] = []

    def call(
        self, method: str, params: dict[str, Any] | None = None, session_id: str | None = None
    ) -> dict[str, Any]:
        self._next_id += 1
        message: dict[str, Any] = {"id": self._next_id, "method": method, "params": params or {}}
        if session_id is not None:
            message["sessionId"] = session_id
        self._conn.send(json.dumps(message))
        while True:
            reply = json.loads(self._conn.recv())
            if reply.get("id") != self._next_id:
                if "method" in reply:
                    self._events.append(reply)
                continue
            if "error" in reply:
                pytest.fail(f"CDP {method} failed: {reply['error']}")
            result: dict[str, Any] = reply.get("result", {})
            return result

    def recv(self) -> dict[str, Any]:
        """The next raw socket message: an event (has "method") or a reply (has "id")."""
        if self._events:
            return self._events.pop(0)
        message: dict[str, Any] = json.loads(self._conn.recv())
        return message

    def set_timeout(self, seconds: float) -> None:
        self._conn.settimeout(seconds)

    def close(self) -> None:
        self._conn.close()


def _model_handler(seen: list[SeenRequest]) -> type[BaseHTTPRequestHandler]:
    """The request handler of the fake model: answers GET /v1/models and POST /v1/chat/completions and
    records every method it sees, OPTIONS preflights included, so the test proves none arrived."""

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:
            seen.append(SeenRequest("GET", self.path, self.headers.get("Origin"), b""))
            if self.path != "/v1/models":
                self._reply(404, {"error": "not found"})
                return
            self._reply(200, {"object": "list", "data": [{"id": MODEL_ID, "object": "model"}]})

        def do_OPTIONS(self) -> None:
            seen.append(SeenRequest("OPTIONS", self.path, self.headers.get("Origin"), b""))
            self._reply(200, {})

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            seen.append(SeenRequest("POST", self.path, self.headers.get("Origin"), body))
            if self.path != "/v1/chat/completions":
                self._reply(404, {"error": "not found"})
                return
            self._reply(
                200,
                {
                    "id": "spike-1",
                    "object": "chat.completion",
                    "model": MODEL_ID,
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": REPLY_TEXT},
                            "finish_reason": "stop",
                        }
                    ],
                },
            )

        def _reply(self, status: int, payload: dict[str, Any]) -> None:
            data = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    return Handler


@pytest.fixture
def loopback_model() -> Iterator[FakeModel]:
    """A fake model server on 127.0.0.1 port 0. Yields its URL and seen requests; stops it at teardown."""
    seen: list[SeenRequest] = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), _model_handler(seen))
    thread = threading.Thread(target=server.serve_forever, name="spike-model-server", daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        yield FakeModel(url=f"http://127.0.0.1:{port}", seen=seen)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def _chrome_worker_socket(driver: Any) -> tuple[_Cdp, str]:
    """A browser CDP connection with an attached session to the running extension service worker.

    Waits on the browser's own Target.targetCreated event, not on a clock poll: under gate load a
    freshly woken MV3 worker can be a short-lived target that fixed-interval /json/list polling misses
    between polls. Each matching event is confirmed by Target.attachToTarget on the same socket: the
    attach reply is the observable state that the worker target is live, so /json/list is never polled.
    The panel page wakes the worker; the panel stays open until the attach succeeds, then is left closed
    for the model calls. The socket timeout bounds the event wait. Fails the test when no worker starts.
    """
    import websocket

    debugger = driver.capabilities["goog:chromeOptions"]["debuggerAddress"]
    with urllib.request.urlopen(
        f"http://{debugger}/json/version", timeout=CDP_TIMEOUT_SECONDS
    ) as resp:
        browser_ws_url = json.load(resp)["webSocketDebuggerUrl"]
    cdp = _Cdp(browser_ws_url)
    try:
        deadline = time.monotonic() + WORKER_START_TIMEOUT_SECONDS
        session_id: str | None = None
        last_attach_error: str | None = None
        try:
            cdp.call("Target.setDiscoverTargets", {"discover": True})
            # An idle MV3 service worker is not a listed target: opening an extension page wakes it.
            driver.get(panel_url("chrome"))
            while session_id is None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                # The per-recv timeout is the time left, so the total wait stays bounded by the deadline.
                cdp.set_timeout(remaining)
                message = cdp.recv()
                if message.get("method") != "Target.targetCreated":
                    continue
                # The type alone selects the event; the extension URL is checked on the attached target,
                # because a fresh worker's event targetInfo can still carry an empty URL.
                target_info = message["params"]["targetInfo"]
                if target_info.get("type") != "service_worker":
                    continue
                try:
                    attached = cdp.call(
                        "Target.attachToTarget",
                        {"targetId": target_info["targetId"], "flatten": True},
                    )
                    info = cdp.call("Target.getTargetInfo", {"targetId": target_info["targetId"]})
                    if str(info["targetInfo"].get("url", "")).startswith("chrome-extension://"):
                        session_id = attached["sessionId"]
                    else:
                        cdp.call("Target.detachFromTarget", {"sessionId": attached["sessionId"]})
                except pytest.fail.Exception as err:
                    # The worker target vanished between event and attach/detach: wait for the next event.
                    last_attach_error = str(err)
                    continue
        except (
            websocket.WebSocketTimeoutException,
            websocket.WebSocketConnectionClosedException,
        ):
            session_id = None
        if driver.current_url != "about:blank":
            driver.get("about:blank")
        if session_id is None:
            detail = f"; last attach error: {last_attach_error}" if last_attach_error else ""
            pytest.fail(
                f"no extension service worker within the deadline: the background did not start{detail}"
            )
        # The wait loop left the budget remaining as the socket timeout; callers evaluate on this
        # socket and need the full per-call timeout.
        cdp.set_timeout(CDP_TIMEOUT_SECONDS)
        return cdp, session_id
    except BaseException:
        # Every escape path (websocket error, failed detach, driver error) closes the socket.
        cdp.close()
        raise


def _chrome_outcome(driver: Any, base_url: str, seen: list[SeenRequest]) -> Any:
    """Runs the model calls in the Chrome background service worker over an attached CDP session.

    Under browser-run load the awaitPromise evaluate can hit the socket timeout without the calls
    failing, and an idle service worker can drop the socket or its execution context. Each attempt gets
    a fresh socket and clears the requests seen so far, so a retried attempt leaves exactly one GET and
    one POST; the evaluate is retried up to CDP_ATTEMPTS times.
    """
    import websocket

    expression = LOOPBACK_CALLS_JS.replace("__BASE__", json.dumps(base_url))
    last_error: BaseException | None = None
    for _ in range(CDP_ATTEMPTS):
        seen.clear()
        cdp: _Cdp | None = None
        try:
            cdp, session_id = _chrome_worker_socket(driver)
            reply = cdp.call(
                "Runtime.evaluate",
                {"expression": expression, "returnByValue": True, "awaitPromise": True},
                session_id=session_id,
            )
            assert "exceptionDetails" not in reply, reply
            return reply["result"]["value"]
        except (
            TimeoutError,
            OSError,
            websocket.WebSocketException,
            pytest.fail.Exception,
            AssertionError,
        ) as err:
            last_error = err
            time.sleep(WORKER_POLL_SECONDS)
        finally:
            if cdp is not None:
                cdp.close()
    assert last_error is not None
    raise last_error


def _grant_state(driver: Any, browser_name: str) -> Any:
    """Asks the background context whether the loopback origin is granted. Makes no model call."""
    if browser_name == "firefox":
        driver.get(f"moz-extension://{FIREFOX_EXTENSION_UUID}{FIREFOX_BACKGROUND_PATH}")
        return driver.execute_async_script(
            "const done = arguments[arguments.length - 1];"
            f"Promise.resolve({PERMISSION_CHECK_JS}).then(done, (err) => done({{ error: String(err) }}));"
        )
    # The worker target can list before its chrome API exists: retry the probe until it answers, bounded.
    deadline = time.monotonic() + WORKER_START_TIMEOUT_SECONDS
    reply: dict[str, Any] = {}
    while time.monotonic() < deadline:
        cdp, session_id = _chrome_worker_socket(driver)
        try:
            reply = cdp.call(
                "Runtime.evaluate",
                {"expression": PERMISSION_CHECK_JS, "returnByValue": True, "awaitPromise": True},
                session_id=session_id,
            )
        finally:
            cdp.close()
        if "exceptionDetails" not in reply:
            result: Any = reply["result"]["value"]
            return result
        time.sleep(WORKER_POLL_SECONDS)
    assert "exceptionDetails" not in reply, reply
    return None


def _firefox_outcome(driver: Any, base_url: str) -> Any:
    """Runs the model calls in the Firefox background page (event page opened in a tab, not the panel)."""
    driver.get(f"moz-extension://{FIREFOX_EXTENSION_UUID}{FIREFOX_BACKGROUND_PATH}")
    identity = driver.execute_script(
        "return (typeof browser !== 'undefined' && browser.runtime && browser.runtime.id) || null"
    )
    assert identity == "kata@kata.invalid", identity
    script = FIREFOX_CALLS_JS.replace("__BASE__", json.dumps(base_url))
    return driver.execute_async_script(script)


# The control-no-grant case keeps a fresh browser: the loopback grant is fixed when the browser starts (see _shareable).
@pytest.mark.parametrize("loopback_grant", [True, False], ids=["granted", "control-no-grant"])
def test_background_reaches_loopback_model(
    browser_name: str, driver: Any, loopback_model: FakeModel, loopback_grant: bool
) -> None:
    if not loopback_grant:
        # Negative control: the grant probe alone, with no model call, on the copy without the manifest grant.
        # Chrome must read False there: the manifest entry is what grants the origin. Firefox: the probe only
        # has to answer a boolean; its value is not asserted (default origins cover loopback, see module docstring).
        state = _grant_state(driver, browser_name)
        if browser_name == "chrome":
            assert state is False, state
        else:
            assert isinstance(state, bool), state
    else:
        outcome = (
            _firefox_outcome(driver, loopback_model.url)
            if browser_name == "firefox"
            else _chrome_outcome(driver, loopback_model.url, loopback_model.seen)
        )
        assert outcome == {"granted": True, "models": [MODEL_ID], "reply": REPLY_TEXT}
        methods_paths = [(request.method, request.path) for request in loopback_model.seen]
        assert methods_paths == [("GET", "/v1/models"), ("POST", "/v1/chat/completions")]
        # The POST carries the extension Origin: moz-extension:// in Firefox, chrome-extension:// in Chrome.
        expected_origin = "moz-extension://" if browser_name == "firefox" else "chrome-extension://"
        post_origin = loopback_model.seen[1].origin
        assert post_origin is not None and post_origin.startswith(expected_origin), post_origin
    # The panel stayed closed. Firefox: no open window is the side panel page. Chrome: chromedriver window
    # handles are tabs and never list a side panel, so check the DevTools targets for a panel url instead.
    panel = panel_url(browser_name)
    if browser_name == "firefox":
        opened = []
        for handle in driver.window_handles:
            driver.switch_to.window(handle)
            opened.append(driver.current_url)
        assert not any(url.startswith(panel) for url in opened), opened
    else:
        debugger = driver.capabilities["goog:chromeOptions"]["debuggerAddress"]
        with urllib.request.urlopen(
            f"http://{debugger}/json/list", timeout=CDP_TIMEOUT_SECONDS
        ) as resp:
            targets = json.load(resp)
        target_urls = [str(target.get("url", "")) for target in targets]
        assert not any(url.startswith(panel) for url in target_urls), target_urls
