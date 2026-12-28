"""End-to-end browser proof of the cloud setups: two OpenAI-compatible setups on loopback, one Strong-list
entry that has no credit, the fallback to the second entry, the answered-by line and the Test results.

The stub kata server leases one relay call whose route has level strong (stub_core.relay_routes). The add-on
runs the stored Strong list: the first fake answers HTTP 402 (no credit), the second answers, and the Scan
tab's p.answered-by names both. Neither key reaches the stub server, and each fake gets only its own key.
Nothing here reaches beyond 127.0.0.1 (the stub core, the two fake providers, the panel).
"""

from __future__ import annotations

import json
import threading
from collections.abc import Callable, Generator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from browser.oidc_harness import storage_get
from browser.panel_page import PANEL_WAIT_SECONDS, click_retrying_stale, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import NO_CONTENT, RELAY_NEXT_PATH, relay_routes, stub_core
from browser.waits import wait_until

LOOPBACK = "127.0.0.1"
CHAT_COMPLETIONS_PATH = "/chat/completions"
NOT_FOUND = 404
PAYMENT_REQUIRED = 402
OK = 200
JSON_TYPE = "application/json"
SHUTDOWN_JOIN_SECONDS = 10

# The two setups added through the page: both OpenAI-compatible, both on loopback.
NAME_ONE = "First"
NAME_TWO = "Second"
MODEL_ONE = "fake-model-one"
MODEL_TWO = "fake-model-two"
KEY_ONE = "sk-first-fake-key-0001"
KEY_TWO = "sk-second-fake-key-0002"

# Selectors of the cloud models page (extension/src/ui/panel/CloudSetupsPage.tsx, CloudLevelLists.tsx).
TABS_SELECTOR = "nav.tabs"
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
SETTINGS_HOME_SELECTOR = "section.settings-home"
CLOUD_KEY_BUTTON_SELECTOR = "section.settings-home wa-button.open-cloudKey"
CLOUD_SETUPS_SELECTOR = "section.cloud-setups"
ADD_SETUP_SELECTOR = "button.cloud-setup-add"
SETUP_FORM_SELECTOR = "form.cloud-setup-form"
FORM_NAME_SELECTOR = f"{SETUP_FORM_SELECTOR} input.cloud-setup-name"
FORM_KIND_SELECTOR = f"{SETUP_FORM_SELECTOR} select.cloud-setup-kind"
FORM_URL_SELECTOR = f"{SETUP_FORM_SELECTOR} input.cloud-setup-base-url"
FORM_KEY_SELECTOR = f"{SETUP_FORM_SELECTOR} input.cloud-setup-key"
FORM_SAVE_SELECTOR = f"{SETUP_FORM_SELECTOR} button.cloud-setup-save"
NOTICE_SELECTOR = ".cloud-setups-notice"
SAVED_NOTICE = "Key saved."
STRONG_SECTION_SELECTOR = 'section.cloud-level[data-level="strong"]'
STRONG_ADD_SELECTOR = f"{STRONG_SECTION_SELECTOR} button.cloud-level-add"
STRONG_SAVE_SELECTOR = f"{STRONG_SECTION_SELECTOR} button.cloud-level-save"
STRONG_ROWS_SELECTOR = f"{STRONG_SECTION_SELECTOR} ol.cloud-level-rows li.cloud-level-row"
TEST_BUTTON_SELECTOR = "button.cloud-levels-test"
TEST_RESULT_SELECTOR = "li.cloud-test-result"
SCAN_TAB_SELECTOR = "nav.tabs wa-tab.tab-scan"
ANSWERED_BY_SCRIPT = (
    "return [...document.querySelectorAll('p.answered-by')].map((n) => n.textContent);"
)

CLOUD_SETUPS_STORAGE_KEY = "cloudSetups"
# The reason copy of no_credit (extension/src/ui/strings.ts PROVIDER_REASON_COPY).
NO_CREDIT_REASON_TEXT = "The cloud provider refused the request because the account has no credit."
# The Scan tab line for a strong-level answer by the second setup after the first had no credit
# (extension/src/ui/answeredByStrings.ts answeredByText).
EXPECTED_ANSWERED_BY = (
    f"Strong: answered by {NAME_TWO} ({MODEL_TWO}), because {NAME_ONE} had no credit."
)

# Relay polls the core every few seconds (RELAY_POLL_MS); the wait covers a couple of polls.
RELAY_WAIT_SECONDS = 30
TEST_WAIT_SECONDS = 60
RELAY_CALL_ID = 1
RELAY_LEASE = "2026-12-31T00:00:00Z"
# A relay call in contract v2: target cloud, and a route whose level is strong, so the add-on runs the Strong list.
RELAY_REQUEST = (
    '{"v":2,"target":"cloud","task_class":"scan_extract","system":"Extract the block number and its concepts.",'
    '"user":"Block 3 covers cell respiration: glycolysis, the Krebs cycle and electron transport.",'
    '"images":[],"temperature":null,"max_tokens":120}'
)
RELAY_ROUTE = {
    "entries": [{"tier": "mid", "engine": "cloud", "deadline_ms": 30000}],
    "cloud_retry_backoff_ms": 0,
    "level": "strong",
}


@pytest.fixture
def browser_name() -> str:
    """Chrome only: the host permission of the loopback origins comes from the Chrome manifest copy."""
    return "chrome"


@dataclass(frozen=True, slots=True)
class RecordedRequest:
    """One request a fake provider received: method, path, headers (lower-case names) and raw body."""

    method: str
    path: str
    headers: dict[str, str]
    body: str


def _fake_answer(body: dict[str, Any]) -> str:
    """The reply text for one Chat Completions body: the colour question names the colour, else the block lines."""
    messages = body.get("messages")
    content = messages[-1].get("content") if isinstance(messages, list) and messages else ""
    if isinstance(content, list) or "colour" in str(content):
        return "COLOR: red"
    return "BLOCK: 3\nCONCEPT: glycolysis | Krebs cycle | electron transport"


@contextmanager
def fake_openai(
    requests: list[RecordedRequest],
    status: int = OK,
    answer_for: Callable[[dict[str, Any]], str] = _fake_answer,
) -> Generator[str]:
    """Serve a fake OpenAI-compatible API on 127.0.0.1 for the with-block; yield its base URL.

    Each request is appended to `requests`. With `status` other than 200 the Chat Completions path
    answers that status with an error body (HTTP 402 maps to no_credit in the add-on's adapter).
    """

    class _FakeOpenAiHandler(BaseHTTPRequestHandler):
        def _reply(self, reply_status: int, payload: dict[str, Any]) -> None:
            encoded = json.dumps(payload).encode("utf-8")
            self.send_response(reply_status)
            self.send_header("Content-Type", JSON_TYPE)
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length).decode("utf-8") if length else ""
            headers = {name.lower(): value for name, value in self.headers.items()}
            requests.append(RecordedRequest(self.command, path, headers, raw))
            if path != CHAT_COMPLETIONS_PATH:
                self.send_response(NOT_FOUND)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if status != OK:
                self._reply(
                    status, {"error": {"message": "payment required", "type": "payment_required"}}
                )
                return
            parsed = json.loads(raw) if raw else {}
            self._reply(
                OK,
                {
                    "model": parsed.get("model"),
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": answer_for(parsed)},
                        }
                    ],
                    "usage": {"prompt_tokens": 11, "completion_tokens": 4},
                },
            )

        def log_message(self, format: str, *args: Any) -> None:
            return

    server = ThreadingHTTPServer((LOOPBACK, 0), _FakeOpenAiHandler)
    thread = threading.Thread(target=server.serve_forever, name="fake-openai", daemon=True)
    thread.start()
    try:
        yield f"http://{LOOPBACK}:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=SHUTDOWN_JOIN_SECONDS)


def _open_signed_in_panel(
    driver: Any, browser_name: str, core_base: str, granted: list[str]
) -> None:
    """Load the panel, seed the session and the loopback origins, then open the panel signed in."""
    open_panel(driver, browser_name)
    seed_session(driver, core_base)
    for base in [core_base, *granted]:
        grant_host_permission(driver, base)
    driver.get(panel_url(browser_name))
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", TABS_SELECTOR))


def _stored_setups(driver: Any) -> list[dict[str, Any]]:
    store = storage_get(driver, CLOUD_SETUPS_STORAGE_KEY) or {}
    return list(store.get("setups") or [])


def _add_setup(driver: Any, name: str, base_url: str, key: str, count: int) -> None:
    """Add one setup through the page form; wait until the stored setups hold `count` entries."""
    select_support = pytest.importorskip("selenium.webdriver.support.select")
    # A saved new setup leaves a blank add form open, so the button is gone for the second setup.
    if not driver.find_elements("css selector", SETUP_FORM_SELECTOR):
        driver.find_element("css selector", ADD_SETUP_SELECTOR).click()
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.find_elements("css selector", SETUP_FORM_SELECTOR),
        )
    name_input = driver.find_element("css selector", FORM_NAME_SELECTOR)
    name_input.clear()
    name_input.send_keys(name)
    select_support.Select(driver.find_element("css selector", FORM_KIND_SELECTOR)).select_by_value(
        "openai"
    )
    url_input = driver.find_element("css selector", FORM_URL_SELECTOR)
    url_input.clear()
    url_input.send_keys(base_url)
    driver.find_element("css selector", FORM_KEY_SELECTOR).send_keys(key)
    driver.find_element("css selector", FORM_SAVE_SELECTOR).click()
    wait_until(
        driver,
        PANEL_WAIT_SECONDS,
        lambda d: len(_stored_setups(d)) == count,
    )


def _strong_row_count(driver: Any) -> int:
    return len(driver.find_elements("css selector", STRONG_ROWS_SELECTOR))


def _save_strong_list(driver: Any, setup_ids: list[str], models: list[str]) -> None:
    """Put both entries in the Strong list through the page and save; wait for the stored entries."""
    select_support = pytest.importorskip("selenium.webdriver.support.select")
    driver.find_element("css selector", STRONG_ADD_SELECTOR).click()
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: _strong_row_count(d) == 1)
    driver.find_element("css selector", STRONG_ADD_SELECTOR).click()
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: _strong_row_count(d) == 2)
    for index, (setup_id, model) in enumerate(zip(setup_ids, models, strict=True)):
        # Re-find the row before each field: every change redraws the list.
        row = driver.find_elements("css selector", STRONG_ROWS_SELECTOR)[index]
        select_support.Select(
            row.find_element("css selector", "select.cloud-level-setup")
        ).select_by_value(setup_id)
        model_input = driver.find_elements("css selector", STRONG_ROWS_SELECTOR)[
            index
        ].find_element("css selector", "input.cloud-level-model")
        model_input.clear()
        model_input.send_keys(model)
    driver.find_element("css selector", STRONG_SAVE_SELECTOR).click()
    wait_until(
        driver,
        PANEL_WAIT_SECONDS,
        lambda d: (
            [
                (entry.get("setupId"), entry.get("model"))
                for entry in (
                    (storage_get(d, CLOUD_SETUPS_STORAGE_KEY) or {}).get("levels") or {}
                ).get("strong", [])
            ]
            == list(zip(setup_ids, models, strict=True))
        ),
    )


def _open_cloud_setups_page(driver: Any) -> None:
    """Open the Settings tab and its Cloud models page."""
    click_retrying_stale(driver, SETTINGS_TAB_SELECTOR)
    wait_until(
        driver,
        PANEL_WAIT_SECONDS,
        lambda d: d.find_elements("css selector", SETTINGS_HOME_SELECTOR),
    )
    driver.execute_script(
        "document.querySelector('section.settings-home wa-button.open-cloudKey').click();"
    )
    wait_until(
        driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", CLOUD_SETUPS_SELECTOR)
    )


@pytest.mark.browser
def test_two_setups_fallback_answered_by_test_results_and_key_isolation(
    browser_name: str, driver: Any
) -> None:
    requests_one: list[RecordedRequest] = []
    requests_two: list[RecordedRequest] = []
    received: list[str] = []
    bodies: list[str] = []
    queries: list[str] = []
    headers: list[dict[str, str]] = []
    call: Mapping[str, Any] = {
        "id": RELAY_CALL_ID,
        "lease_expires_at": RELAY_LEASE,
        "request": RELAY_REQUEST,
        "route": RELAY_ROUTE,
    }
    # The relay loop polls from sign-in on: the call is leased only once the Strong list is saved.
    routes = relay_routes(call)
    lease = routes[RELAY_NEXT_PATH]
    saved = threading.Event()
    routes[RELAY_NEXT_PATH] = lambda: lease() if saved.is_set() else NO_CONTENT
    with (
        fake_openai(requests_one, status=PAYMENT_REQUIRED) as first_base,
        fake_openai(requests_two) as second_base,
        stub_core(routes, received, bodies, queries, headers) as core_base,
    ):
        _open_signed_in_panel(driver, browser_name, core_base, [first_base, second_base])
        _open_cloud_setups_page(driver)

        # C1: two setups through the page, then both entries in the Strong list, saved.
        _add_setup(driver, NAME_ONE, first_base, KEY_ONE, 1)
        _add_setup(driver, NAME_TWO, second_base, KEY_TWO, 2)
        setup_ids = [setup["id"] for setup in _stored_setups(driver)]
        _save_strong_list(driver, setup_ids, [MODEL_ONE, MODEL_TWO])
        saved.set()

        # C2: the leased call of level strong reaches the first fake with its entry's model; the first
        # fake answers 402 and the second answers, so the result is posted to the stub core.
        wait_until(
            driver,
            RELAY_WAIT_SECONDS,
            lambda _d: f"POST /relay/{RELAY_CALL_ID}/result" in received,
        )
        assert requests_one, "the first fake never got the call"
        assert all(request.path == CHAT_COMPLETIONS_PATH for request in requests_one), requests_one
        assert all(json.loads(request.body)["model"] == MODEL_ONE for request in requests_one), (
            requests_one
        )
        assert requests_two, "the second fake never got the fallback call"
        assert all(json.loads(request.body)["model"] == MODEL_TWO for request in requests_two), (
            requests_two
        )

        # C3: the Scan tab's answered-by line names the second setup, its model, and the first had no credit.
        click_retrying_stale(driver, SCAN_TAB_SELECTOR)
        wait_until(
            driver,
            RELAY_WAIT_SECONDS,
            lambda d: EXPECTED_ANSWERED_BY in (d.execute_script(ANSWERED_BY_SCRIPT) or []),
        )

        # C4: Test shows one result per Strong entry; the first names the setup, its model and the reason.
        _open_cloud_setups_page(driver)
        driver.find_element("css selector", TEST_BUTTON_SELECTOR).click()
        wait_until(
            driver,
            TEST_WAIT_SECONDS,
            lambda d: len(d.find_elements("css selector", TEST_RESULT_SELECTOR)) == 2,
        )
        results = [node.text for node in driver.find_elements("css selector", TEST_RESULT_SELECTOR)]
        assert len(results) == 2, results
        assert (
            NAME_ONE in results[0]
            and MODEL_ONE in results[0]
            and NO_CREDIT_REASON_TEXT in results[0]
        ), results[0]
        assert NAME_TWO in results[1] and MODEL_TWO in results[1] and "works" in results[1], (
            results[1]
        )

        # C5: neither key is in any request the stub kata server got; each fake got only its own key.
        assert all(KEY_ONE not in body and KEY_TWO not in body for body in bodies), bodies
        assert all(KEY_ONE not in line and KEY_TWO not in line for line in received), received
        sent = json.dumps([queries, headers])
        assert KEY_ONE not in sent and KEY_TWO not in sent, sent
        assert all(
            request.headers.get("authorization") == f"Bearer {KEY_ONE}"
            and KEY_TWO not in request.body
            for request in requests_one
        ), requests_one
        assert all(
            request.headers.get("authorization") == f"Bearer {KEY_TWO}"
            and KEY_ONE not in request.body
            for request in requests_two
        ), requests_two
