"""Browser proof of the cloud key path: save a key in the panel, the relay answers a call through a fake Anthropic.

Runs once per browser (browser_name param, see conftest.py). The stub core, the fake local model and the fake
Anthropic API all run on 127.0.0.1; the Anthropic origin in the panel is never reached.

Save always stores the Anthropic base URL (https only), so after Save the test points the stored key at the
fake (plain http on 127.0.0.1) before the relay may lease a call. A relay.cloud call leased earlier would go
to the real API, so the stub core answers the relay poll with no content until the fake is in place.
"""

from __future__ import annotations

import json
import threading
from typing import Any

import pytest

from browser.conftest import LOOPBACK_HOST_PATTERN
from browser.fake_anthropic import ANSWER_TEXT, MESSAGES_PATH, RecordedRequest, fake_anthropic
from browser.fake_local_model import fake_local_model
from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session
from browser.stub_core import NO_CONTENT, RELAY_NEXT_PATH, relay_routes, stub_core
from browser.waits import page_text, wait_text

LOOPBACK = "127.0.0.1"
# Storage keys: the local model settings (extension/src/localModel.ts LOCAL_MODEL_KEY) and the cloud key (extension/src/cloudKey.ts).
LOCAL_MODEL_KEY = "kata.localModel"
CLOUD_KEY_STORAGE_KEY = "cloudKey"
# The Anthropic origin Save grants and stores (extension/src/config.ts ANTHROPIC_BASE_URL).
ANTHROPIC_ORIGIN = "https://api.anthropic.com"
ANTHROPIC_HOST_PATTERN = "https://api.anthropic.com/*"
SENTINEL_KEY = "sk-ant-api03-sentinel-browser-test-key"
# maskKey keeps this many head/tail chars of the key (extension/src/cloudKey.ts MASK_HEAD_CHARS/MASK_TAIL_CHARS).
MASK_HEAD_CHARS = 7
MASK_TAIL_CHARS = 4
DIRECT_BROWSER_HEADER = "anthropic-dangerous-direct-browser-access"
TABS_SELECTOR = "nav.tabs"
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
OPEN_CLOUD_KEY_SELECTOR = ".open-cloudKey"
CLOUD_KEY_FORM_SELECTOR = ".cloud-key-form"
CLOUD_KEY_STATE_SELECTOR = ".cloud-key-state"
CLOUD_KEY_INPUT_SELECTOR = ".cloud-key-input"
CLOUD_KEY_SAVE_SELECTOR = ".cloud-key-save"
CLOUD_KEY_CLEAR_SELECTOR = ".cloud-key-clear"
CLOUD_KEY_NOTICE_SELECTOR = ".cloud-key-notice"
CLOUD_KEY_KIND_SELECTOR = ".cloud-key-kind"
CLOUD_KEY_MODEL_SELECTOR = ".cloud-key-model"
CLOUD_KEY_ENGINE_ORDER_SELECTOR = ".cloud-key-engine-order"
# The anthropic kind and its default model (extension/src/cloudKey.ts KIND_DEFAULTS); the form prefills both.
DEFAULT_KIND = "anthropic"
DEFAULT_MODEL = "claude-haiku-5-5"
DEFAULT_ENGINE_ORDER = "auto"
# Notice and state texts (extension/src/ui/strings.ts TEXT_CLOUD_KEY).
KEY_SAVED_TEXT = "Key saved."
KEY_CLEARED_TEXT = "Key cleared."
STORED_AS_TEXT = "Stored key:"
NO_KEY_TEXT = "No key saved."
# Relay polls the core every few seconds (RELAY_POLL_MS); the wait covers a couple of polls.
RELAY_WAIT_SECONDS = 30
RELAY_CALL_ID = 1
RELAY_LEASE = "2026-12-31T00:00:00Z"
# The query of a cloud relay poll (the add-on polls GET /relay/next?target=cloud&...).
CLOUD_POLL_QUERY = "target=cloud"
LOCAL_POLL_QUERY = "target=local"
# The neutral request the core relays (extension/src/neutral.ts NeutralRequest): the adapter reads images and user from it.
RELAY_REQUEST = (
    '{"v":2,"target":"cloud","task_class":"ping","system":"","user":"ping","images":[],'
    '"temperature":null,"max_tokens":1}'
)
# Polls after the clear that must be seen before the poll kinds are judged (the first may be in flight).
POLLS_AFTER_CLEAR = 2


@pytest.fixture
def granted_hosts() -> list[str]:
    """Chrome's manifest copy grants the loopback stub and the Anthropic origin Save stores (Firefox ignores it).

    Fresh browser, not the shared one: the granted hosts are fixed when the browser starts (see _shareable).
    """
    return [LOOPBACK_HOST_PATTERN, ANTHROPIC_HOST_PATTERN]


def _seed_local_model(driver: Any, port: int) -> None:
    settings = {
        "scheme": "http",
        "host": LOOPBACK,
        "port": port,
    }
    reply = driver.execute_async_script(SEED_SCRIPT, LOCAL_MODEL_KEY, settings)
    assert reply == {"ok": True}, reply


def _port_of(base: str) -> int:
    return int(base.rsplit(":", 1)[1])


def _gated_relay_routes(
    call: dict[str, Any], lease_open: threading.Event, queries: list[str]
) -> dict[str, Any]:
    """The relay routes, but only a cloud poll leases `call`, and only once lease_open is set.

    The local lane polls too and would take the one call it does not own, so every other poll gets no content.
    stub_core runs the route under its record lock, so queries[-1] is the query of the poll being answered.
    """
    routes = relay_routes(call)
    lease = routes[RELAY_NEXT_PATH]

    def gated() -> Any:
        is_cloud_poll = CLOUD_POLL_QUERY in queries[-1]
        return lease() if lease_open.is_set() and is_cloud_poll else NO_CONTENT

    routes[RELAY_NEXT_PATH] = gated
    return routes


def _open_signed_in_panel(driver: Any, browser_name: str, core_base: str, local_base: str) -> None:
    """Load the panel with the local model on, the signed-in session, and the host grants the flow needs."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    _seed_local_model(driver, _port_of(local_base))
    seed_session(driver, core_base)
    # Save asks for the Anthropic origin; the grant is made here so the click does not need a browser prompt.
    for base in [core_base, local_base, ANTHROPIC_ORIGIN]:
        grant_host_permission(driver, base)
    driver.get(panel_url(browser_name))
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))


def _open_cloud_key_page(driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    stale = pytest.importorskip("selenium.common.exceptions").StaleElementReferenceException
    # The settings home redraws once the study profile loads and stales a button found before; click again.
    clicker = webdriver_support.WebDriverWait(
        driver, PANEL_WAIT_SECONDS, ignored_exceptions=(stale,)
    )
    clicker.until(lambda d: d.find_element("css selector", SETTINGS_TAB_SELECTOR).click() or True)
    clicker.until(lambda d: d.find_element("css selector", OPEN_CLOUD_KEY_SELECTOR).click() or True)
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(
        lambda d: d.execute_script(f"return !!document.querySelector('{CLOUD_KEY_FORM_SELECTOR}')")
    )


def _store_cloud_key(driver: Any, base_url: str) -> None:
    """Point the stored cloud key at base_url with the sentinel key, the anthropic kind and its default model."""
    stored = {
        "apiKey": SENTINEL_KEY,
        "baseUrl": base_url,
        "kind": DEFAULT_KIND,
        "model": DEFAULT_MODEL,
    }
    reply = driver.execute_async_script(SEED_SCRIPT, CLOUD_KEY_STORAGE_KEY, stored)
    assert reply == {"ok": True}, reply


def _select_value(driver: Any, selector: str) -> str:
    return driver.execute_script(f"return document.querySelector('{selector}').value")


def test_cloud_key_round_trip(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    call = {
        "id": RELAY_CALL_ID,
        "lease_expires_at": RELAY_LEASE,
        "request": RELAY_REQUEST,
        "kind": "relay.cloud",
    }
    lease_open = threading.Event()
    received: list[str] = []
    bodies: list[str] = []
    queries: list[str] = []
    headers: list[dict[str, str]] = []
    anthropic_requests: list[RecordedRequest] = []
    with (
        fake_local_model() as local_base,
        fake_anthropic(anthropic_requests) as anthropic_base,
        stub_core(
            _gated_relay_routes(call, lease_open, queries), received, bodies, queries, headers
        ) as core_base,
    ):
        _open_signed_in_panel(driver, browser_name, core_base, local_base)
        _open_cloud_key_page(driver)
        driver.find_element("css selector", CLOUD_KEY_INPUT_SELECTOR).send_keys(SENTINEL_KEY)
        driver.find_element("css selector", CLOUD_KEY_SAVE_SELECTOR).click()
        wait_text(driver, CLOUD_KEY_NOTICE_SELECTOR, KEY_SAVED_TEXT)
        input_value = driver.execute_script(
            f"return document.querySelector('{CLOUD_KEY_INPUT_SELECTOR}').value"
        )
        assert input_value == "", input_value
        state = page_text(driver, CLOUD_KEY_STATE_SELECTOR)
        masked = f"{SENTINEL_KEY[:MASK_HEAD_CHARS]}...{SENTINEL_KEY[-MASK_TAIL_CHARS:]}"
        assert STORED_AS_TEXT in state and masked in state and SENTINEL_KEY not in state, state
        # The redraw after Save reads the saved provider settings back into the form.
        assert _select_value(driver, CLOUD_KEY_KIND_SELECTOR) == DEFAULT_KIND
        assert _select_value(driver, CLOUD_KEY_MODEL_SELECTOR) == DEFAULT_MODEL
        assert _select_value(driver, CLOUD_KEY_ENGINE_ORDER_SELECTOR) == DEFAULT_ENGINE_ORDER

        grant_host_permission(driver, anthropic_base)
        _store_cloud_key(driver, anthropic_base)
        lease_open.set()
        wait = webdriver_support.WebDriverWait(driver, RELAY_WAIT_SECONDS)
        wait.until(lambda _d: f"POST /relay/{RELAY_CALL_ID}/result" in received)

        assert len(anthropic_requests) == 1, anthropic_requests
        sent = anthropic_requests[0]
        assert sent.method == "POST" and sent.path == MESSAGES_PATH, sent
        assert sent.headers.get("x-api-key") == SENTINEL_KEY, sent.headers
        assert sent.headers.get(DIRECT_BROWSER_HEADER) == "true", sent.headers
        # bodies and received are appended under one lock in stub_core._handler_for, so the index
        # lookup stays aligned even when overlapping requests arrive on the threading server.
        result_body = bodies[received.index(f"POST /relay/{RELAY_CALL_ID}/result")]
        # The core takes the neutral result under "result" (extension/src/neutral.ts NeutralResult).
        result = json.loads(result_body)["result"]
        assert result.get("engine") == "cloud" and result.get("usage") is not None, result
        assert result.get("text") == ANSWER_TEXT, result

        driver.find_element("css selector", CLOUD_KEY_CLEAR_SELECTOR).click()
        wait_text(driver, CLOUD_KEY_NOTICE_SELECTOR, KEY_CLEARED_TEXT)
        assert NO_KEY_TEXT in page_text(driver, CLOUD_KEY_STATE_SELECTOR)
        polls_at_clear = len(queries)
        wait.until(lambda _d: len(queries) >= polls_at_clear + POLLS_AFTER_CLEAR)
        later_polls = queries[polls_at_clear + 1 :]
        assert later_polls and any(LOCAL_POLL_QUERY in poll for poll in later_polls), later_polls
        assert len(anthropic_requests) == 1, anthropic_requests

    assert not any(SENTINEL_KEY in text for text in [*bodies, *received, *queries]), received
    assert not any(
        SENTINEL_KEY in value for request_headers in headers for value in request_headers.values()
    ), headers
