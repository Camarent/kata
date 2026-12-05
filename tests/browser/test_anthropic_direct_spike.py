"""Spike: a MV3 background page calls the Anthropic Messages API directly, with a dummy key.

The background runs the call in the same way as test_loopback_spike: Chrome evaluates it in the service
worker over the browser's CDP socket, Firefox runs it in the hidden background page opened in a tab (not the
panel). The key is the dummy sk-ant-invalid-spike: the API must answer 401 authentication_error, which proves
the request left the browser and the body is readable (not an opaque or CORS-blocked fetch error).

The Chrome copy grants https://api.anthropic.com/* as a host permission (conftest granted_hosts). Firefox loads
the built manifest; https://*/* is only in optional_host_permissions and this spike does not request it, so the
Firefox host grant is not controlled. Findings: docs/research/addon-cloud-key-spike.md.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from browser.conftest import FIREFOX_EXTENSION_UUID
from browser.test_loopback_spike import (
    FIREFOX_BACKGROUND_PATH,
    _Cdp,
    _chrome_worker_socket,
)

ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
ANTHROPIC_HOST_PATTERN = "https://api.anthropic.com/*"
DUMMY_KEY = "sk-ant-invalid-spike"
ANTHROPIC_VERSION = "2023-06-01"
DIRECT_BROWSER_HEADER = "anthropic-dangerous-direct-browser-access"
# The model is never reached with a dummy key; any model name the API accepts in the request shape works.
MODEL_ID = "claude-haiku-4-5"
# The call runs in the background context and resolves to { status, errorType, body } or { error }.
CALL_JS = """
(async () => {
  const headers = __HEADERS__;
  try {
    const response = await fetch("__URL__", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "__MODEL__", max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
    });
    const body = await response.text();
    let errorType = null;
    try {
      errorType = JSON.parse(body).error?.type ?? null;
    } catch (parseError) {
      errorType = null;
    }
    return { status: response.status, errorType, body };
  } catch (err) {
    return { error: String(err) };
  }
})()
"""


def _call_expression(direct_header: bool) -> str:
    """The JS that makes the call. direct_header False is the control: the browser-access header is dropped."""
    headers: dict[str, str] = {
        "x-api-key": DUMMY_KEY,
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json",
    }
    if direct_header:
        headers[DIRECT_BROWSER_HEADER] = "true"
    return (
        CALL_JS.replace("__HEADERS__", json.dumps(headers))
        .replace("__URL__", ANTHROPIC_URL)
        .replace("__MODEL__", MODEL_ID)
    )


@pytest.fixture
def granted_hosts(request: pytest.FixtureRequest) -> list[str]:
    """The Chrome copy grants the Anthropic host; a control case parametrizes an empty list."""
    return list(getattr(request, "param", [ANTHROPIC_HOST_PATTERN]))


def _anthropic_outcome(
    driver: Any, browser_name: str, direct_header: bool = True
) -> dict[str, Any]:
    """Runs the Messages call in the extension background and returns what the browser reported."""
    expression = _call_expression(direct_header)
    if browser_name == "firefox":
        driver.get(f"moz-extension://{FIREFOX_EXTENSION_UUID}{FIREFOX_BACKGROUND_PATH}")
        result: dict[str, Any] = driver.execute_async_script(
            "const done = arguments[arguments.length - 1];"
            f"({expression}).then(done, (err) => done({{ error: String(err) }}));"
        )
        return result
    cdp = _Cdp(_chrome_worker_socket(driver))
    try:
        reply = cdp.call(
            "Runtime.evaluate",
            {"expression": expression, "returnByValue": True, "awaitPromise": True},
        )
    finally:
        cdp.close()
    assert "exceptionDetails" not in reply, reply
    value: dict[str, Any] = reply["result"]["value"]
    return value


def _assert_readable_401(outcome: dict[str, Any]) -> None:
    """Fails with the page's own error first, so a { error } result is not a KeyError."""
    assert "error" not in outcome, outcome
    assert outcome["status"] == 401, outcome
    assert outcome["errorType"] == "authentication_error", outcome
    # A missing x-api-key also gives 401 authentication_error; the invalid-key message proves the key was sent.
    assert "invalid x-api-key" in outcome["body"], outcome


def test_background_reaches_anthropic(
    browser_name: str, driver: Any, granted_hosts: list[str]
) -> None:
    _assert_readable_401(_anthropic_outcome(driver, browser_name))


@pytest.mark.parametrize("granted_hosts", [[]], ids=["control-no-host-grant"], indirect=True)
def test_control_without_host_grant_reads_401(
    browser_name: str, driver: Any, granted_hosts: list[str]
) -> None:
    # Observed on both browsers: the 401 is still readable without the host grant (see the doc).
    _assert_readable_401(_anthropic_outcome(driver, browser_name))


def test_control_without_direct_header_reads_401(browser_name: str, driver: Any) -> None:
    # Observed on both browsers: the 401 is still readable without the browser-access header (see the doc).
    _assert_readable_401(_anthropic_outcome(driver, browser_name, direct_header=False))
