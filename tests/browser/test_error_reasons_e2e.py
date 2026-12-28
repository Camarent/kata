"""End to end: the real core, worker and add-on in a real browser, with only the provider faked.

Each cause of a failed scan reaches the panel's error banner (.scan-error-message) with its reason text. The
provider's error bodies follow the public error documentation of the Anthropic Messages API: an "error" type
with an error.type (invalid_request_error, authentication_error, not_found_error, request_too_large) and an
error.message. Nothing here reaches beyond 127.0.0.1 (the fake provider, the page, the panel and the core).

secret_blocked is not in this file: a scan cannot cause it, because the page read already removes the blocks
that hold a secret before any call. Its proof is the chain test of the engine cloud path and the panel test of
the failure copy.
"""

from __future__ import annotations

import json
import socket
import sys
import threading
from functools import partial
from pathlib import Path
from typing import Any

import pytest

from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser import oidc_harness
from browser.fake_anthropic import (
    CLASSIFY_MARKER,
    EXTRACT_MARKER,
    FailureFor,
    RecordedRequest,
    fake_anthropic,
    line_reply,
)
from browser.scan_e2e_support import (
    PAGE_PATH,
    PLAN,
    QUIET_WAIT_SECONDS,
    SCAN_WAIT_SECONDS,
    jobs_rows,
    open_page_and_signed_in_panel,
    quiet_condition,
    start_panel_scan,
)
from browser import scan_e2e_support
from browser.waits import wait_until

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))

# Re-exported so pytest registers the harness and scan fixtures for this module.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core
dev_db_env = oidc_harness.dev_db_env
browser_name = scan_e2e_support.browser_name
granted_hosts = scan_e2e_support.granted_hosts
worker = scan_e2e_support.worker

LOOPBACK_HOST = "127.0.0.1"
# A page with more parts than the add-on keeps extract jobs in flight (SCAN_EXTRACT_WINDOW), so a stopped
# scan leaves parts that never got a job.
MANY_PARTS_PAGE_PATH = "/scan_many_parts.html"
# The panel's error banner and its Open settings button.
ERROR_TEXT_SCRIPT = (
    "const message = document.querySelector('.scan-error-message');"
    " return message ? message.textContent : null;"
)
SETTINGS_BUTTON_SCRIPT = "return document.querySelector('button.scan-open-settings') !== null;"
# The Anthropic Messages error bodies, one per status the scan cases use.
NO_CREDIT_BODY = {
    "type": "error",
    "error": {
        "type": "invalid_request_error",
        "message": "Your credit balance is too low to access the Anthropic API.",
    },
}
KEY_REJECTED_BODY = {
    "type": "error",
    "error": {"type": "authentication_error", "message": "invalid x-api-key"},
}
MODEL_NOT_FOUND_BODY = {
    "type": "error",
    "error": {"type": "not_found_error", "message": "model: claude-haiku-5-5 not found"},
}
TOO_LARGE_BODY = {
    "type": "error",
    "error": {"type": "request_too_large", "message": "Request exceeds the maximum allowed size."},
}
BAD_REQUEST = 400
UNAUTHORIZED = 401
NOT_FOUND = 404
TOO_LARGE = 413
# The reason texts: the copy of each reason (happened, cause, next) joined by one space.
NO_CREDIT_TEXT = (
    "The cloud provider refused the request because the account has no credit."
    " The balance of this key is used up. Add credit at the provider, then try again."
)
KEY_REJECTED_TEXT = (
    "The cloud provider rejected the key. The key is wrong, expired or revoked."
    " Check the setup under Cloud models in Settings and save it again."
)
MODEL_NOT_FOUND_TEXT = (
    "The cloud provider does not know the model. The model name is wrong or this key cannot use it."
    " Check the provider and the model under Cloud models in Settings."
)
TOO_LARGE_TEXT = (
    "The text is too large for one request. The model or the server accepts less text at once."
    " Select a shorter part, or choose another model in Settings."
)
OFFLINE_TEXT = (
    "The cloud provider could not be reached. Your connection is down or the provider address is wrong."
    " Check your connection, then try again."
)
PERMISSION_MISSING_TEXT = (
    "The browser does not allow access to the address of the cloud provider."
    " Access to that address was not granted. Open Cloud models in Settings and press Test models to allow it."
)


def _every_request_fails(status: int, error_body: dict[str, Any]) -> FailureFor:
    """A failure function that fails each Messages request with the same status and error body."""

    def failure_for(_body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        return status, error_body

    return failure_for


def _classify_parts(requests: list[RecordedRequest]) -> int:
    """The number of parts the page has: the chunks of the classify request the add-on sent."""
    for request in requests:
        body = json.loads(request.body)
        if CLASSIFY_MARKER in str(body.get("system") or ""):
            content = body["messages"][0]["content"]
            user = "".join(block["text"] for block in content if block.get("type") == "text")
            return len(json.loads(user)["chunks"])
    raise AssertionError("no classify request was recorded")


def _scan_error_text(
    driver: Any,
    browser_name: str,
    page_server: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    provider: str,
) -> str:
    """Sign in, scan the page from the panel and wait until the error banner shows its text."""
    _page, panel = open_page_and_signed_in_panel(
        driver, browser_name, page_server, oidc_core, fake_idp, provider
    )
    driver.switch_to.window(panel)
    start_panel_scan(driver, panel, PAGE_PATH)
    wait_until(
        driver,
        SCAN_WAIT_SECONDS,
        lambda d: d.execute_script(ERROR_TEXT_SCRIPT) is not None,
    )
    return driver.execute_script(ERROR_TEXT_SCRIPT)


@pytest.mark.browser
@pytest.mark.parametrize(
    ("status", "error_body", "expected_text"),
    [
        pytest.param(BAD_REQUEST, NO_CREDIT_BODY, NO_CREDIT_TEXT, id="no_credit"),
        pytest.param(UNAUTHORIZED, KEY_REJECTED_BODY, KEY_REJECTED_TEXT, id="key_rejected"),
        pytest.param(NOT_FOUND, MODEL_NOT_FOUND_BODY, MODEL_NOT_FOUND_TEXT, id="model_not_found"),
        pytest.param(TOO_LARGE, TOO_LARGE_BODY, TOO_LARGE_TEXT, id="too_large"),
    ],
)
def test_provider_error_status_shows_its_reason_text_in_the_panel(
    status: int,
    error_body: dict[str, Any],
    expected_text: str,
    browser_name: str,
    driver: Any,
    page_server: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, failure_for=_every_request_fails(status, error_body)) as provider:
        shown = _scan_error_text(
            driver, browser_name, page_server, oidc_core, fake_idp, provider
        )

    assert shown == expected_text, shown
    assert requests, "the add-on never called the provider"


@pytest.mark.browser
def test_unreachable_provider_address_shows_the_offline_text(
    browser_name: str,
    driver: Any,
    page_server: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    worker: threading.Thread,
) -> None:
    # Bind an ephemeral loopback port, then close it: nothing listens there when the scan calls it.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind((LOOPBACK_HOST, 0))
        closed_port = probe.getsockname()[1]

    shown = _scan_error_text(
        driver,
        browser_name,
        page_server,
        oidc_core,
        fake_idp,
        f"http://{LOOPBACK_HOST}:{closed_port}",
    )

    assert shown == OFFLINE_TEXT, shown


@pytest.mark.browser
def test_address_without_browser_permission_shows_the_permission_text_and_sends_nothing(
    browser_name: str,
    driver: Any,
    page_server: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    worker: threading.Thread,
) -> None:
    # The tests grant 127.0.0.1 only; localhost reaches the same fake but has no permission.
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests) as provider:
        ungranted = provider.replace(LOOPBACK_HOST, "localhost", 1)
        shown = _scan_error_text(
            driver, browser_name, page_server, oidc_core, fake_idp, ungranted
        )

    assert shown == PERMISSION_MISSING_TEXT, shown
    assert requests == [], requests


@pytest.mark.browser
def test_no_credit_after_classify_stops_the_scan_and_leaves_no_graph_job(
    browser_name: str,
    driver: Any,
    page_server: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    db: ScratchDatabase,
    worker: threading.Thread,
) -> None:
    # The classify call answers; every later call fails with the no credit error.
    def classify_then_no_credit(body: dict[str, Any]) -> tuple[int, dict[str, Any]] | None:
        if CLASSIFY_MARKER in str(body.get("system") or ""):
            return None
        return BAD_REQUEST, NO_CREDIT_BODY

    requests: list[RecordedRequest] = []
    with fake_anthropic(
        requests,
        answer_for=partial(line_reply, plan=PLAN),
        failure_for=classify_then_no_credit,
    ) as provider:
        _page, panel = open_page_and_signed_in_panel(
            driver,
            browser_name,
            page_server,
            oidc_core,
            fake_idp,
            provider,
            path=MANY_PARTS_PAGE_PATH,
        )
        driver.switch_to.window(panel)
        start_panel_scan(driver, panel, MANY_PARTS_PAGE_PATH)
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: d.execute_script(ERROR_TEXT_SCRIPT) is not None,
        )
        shown = driver.execute_script(ERROR_TEXT_SCRIPT)
        settings_shown = driver.execute_script(SETTINGS_BUTTON_SCRIPT)
        rows_at_error = jobs_rows(db)
        wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db))
        rows_after_quiet = jobs_rows(db)

    assert shown == NO_CREDIT_TEXT, shown
    assert settings_shown is True, settings_shown
    assert not any(kind == "scan.graph" for _, kind, _ in rows_after_quiet), rows_after_quiet
    assert rows_after_quiet == rows_at_error, (rows_at_error, rows_after_quiet)
    extract_jobs = [row for row in rows_after_quiet if row[1] == "scan.extract"]
    extract_calls = [request for request in requests if EXTRACT_MARKER in request.body]
    parts = _classify_parts(requests)
    assert 0 < len(extract_jobs) < parts, (extract_jobs, parts)
    assert len(extract_calls) < parts, (len(extract_calls), parts)
