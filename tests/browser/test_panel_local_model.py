"""Browser proof of the add-on local model: panel status, settings checks, the relay and a failed job row.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core, the fake model, extension pages).
"""

from __future__ import annotations

import socket
from typing import Any

import pytest

from browser.fake_local_model import ANSWER_TEXT, MODEL_NAME, fake_local_model
from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session
from browser.stub_core import relay_routes, stub_core
from browser.waits import page_text, wait_text

LOOPBACK = "127.0.0.1"
# Storage key of the local model settings (extension/src/localModel.ts LOCAL_MODEL_KEY).
LOCAL_MODEL_KEY = "kata.localModel"
TABS_SELECTOR = "nav.tabs"
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
SETTINGS_HOME_SELECTOR = "section.settings-home"
MODELS_BUTTON_SELECTOR = "section.settings-home wa-button.open-models"
ADDRESS_SELECTOR = ".local-model-address"
PORT_SELECTOR = ".local-model-port"
STATUS_SELECTOR = ".local-model-status"
CHECK_SELECTOR = ".local-model-check"
HOST_INPUT_SELECTOR = ".local-model-host-input"
SAVE_SELECTOR = ".local-model-save"
NOTICE_SELECTOR = ".local-model-notice"
MODELHOST_STATUS_SELECTOR = ".modelhost-status"
MODELHOST_TEXT_SELECTOR = ".modelhost-text"
# Relay polls the core every few seconds (RELAY_POLL_MS); the wait covers a couple of polls.
RELAY_WAIT_SECONDS = 30
RELAY_CALL_ID = 1
RELAY_LEASE = "2026-12-31T00:00:00Z"
# A relay call in contract v2 (core/kata_core/relay/contract.py NeutralRequest): no model or url key, the add-on fills the model.
RELAY_REQUEST = (
    '{"v":2,"target":"local","task_class":"chat","system":"","user":"hi",'
    '"images":[],"temperature":null,"max_tokens":64}'
)
# A job the core fails with the relay_offline reason (extension/src/localModel.ts JOB_FAILURE_TEXT map).
FAILED_JOB_ID = 7
OFFLINE_JOB_TEXT = "The PC worker is offline. It is not running or cannot reach the server. Start the PC worker, then try again."
OFFLINE_PROBE_TEXT = "Answers: no. local model server is offline"
BAD_HOST = "user@nas.lan"
TYPED_HOST = "10.1.2.3"
HOST_REFUSED_TEXT = "local model host must not contain credentials"


def _closed_port() -> int:
    """A loopback port with nothing listening: bind, read the port, close before the test uses it."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((LOOPBACK, 0))
        return int(sock.getsockname()[1])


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


def _open_signed_in_panel(
    driver: Any,
    browser_name: str,
    core_base: str,
    granted: list[str],
    local_port: int | None = None,
) -> None:
    """Load the panel, seed the local model settings and the signed-in session, grant the origins, then open the panel."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    if local_port is not None:
        _seed_local_model(driver, local_port)
    seed_session(driver, core_base)
    for base in [core_base, *granted]:
        grant_host_permission(driver, base)
    driver.get(panel_url(browser_name))
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))


def _open_settings_tab(driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    stale = pytest.importorskip("selenium.common.exceptions").StaleElementReferenceException
    # The panel can redraw right after its tabs appear; retry the click when it hits a detached node.
    clicker = webdriver_support.WebDriverWait(
        driver, PANEL_WAIT_SECONDS, ignored_exceptions=(stale,)
    )
    clicker.until(lambda d: d.find_element("css selector", SETTINGS_TAB_SELECTOR).click() or True)
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(
        lambda d: d.execute_script(f"return !!document.querySelector('{SETTINGS_HOME_SELECTOR}')")
    )
    # The local model form lives on the Models page, opened from the settings home button.
    driver.find_element("css selector", MODELS_BUTTON_SELECTOR).click()
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{ADDRESS_SELECTOR}')"))


def test_panel_shows_address_port_model_and_answer(browser_name: str, driver: Any) -> None:
    with fake_local_model() as model_base, stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base, [model_base], _port_of(model_base))
        _open_settings_tab(driver)
        assert LOOPBACK in page_text(driver, ADDRESS_SELECTOR)
        assert str(_port_of(model_base)) in page_text(driver, PORT_SELECTOR)
        driver.find_element("css selector", CHECK_SELECTOR).click()
        wait_text(driver, STATUS_SELECTOR, f"Answers: yes (model {MODEL_NAME})")


def test_queued_call_is_relayed_and_answer_posted(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    received: list[str] = []
    bodies: list[str] = []
    call = {"id": RELAY_CALL_ID, "lease_expires_at": RELAY_LEASE, "request": RELAY_REQUEST}
    with (
        fake_local_model() as model_base,
        stub_core(relay_routes(call), received, bodies) as core_base,
    ):
        _open_signed_in_panel(driver, browser_name, core_base, [model_base], _port_of(model_base))
        wait = webdriver_support.WebDriverWait(driver, RELAY_WAIT_SECONDS)
        wait.until(lambda _d: any(ANSWER_TEXT in body for body in bodies))
    assert f"POST /relay/{RELAY_CALL_ID}/result" in received, received


def test_stopped_model_shows_offline_text(browser_name: str, driver: Any) -> None:
    port = _closed_port()
    with stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base, [f"http://{LOOPBACK}:{port}"], port)
        _open_settings_tab(driver)
        driver.find_element("css selector", CHECK_SELECTOR).click()
        wait_text(driver, STATUS_SELECTOR, OFFLINE_PROBE_TEXT)
        assert OFFLINE_PROBE_TEXT in page_text(driver, STATUS_SELECTOR)


def test_host_with_credentials_is_refused(browser_name: str, driver: Any) -> None:
    with stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base, [])
        _open_settings_tab(driver)
        host = driver.find_element("css selector", HOST_INPUT_SELECTOR)
        host.clear()
        host.send_keys(BAD_HOST)
        driver.find_element("css selector", SAVE_SELECTOR).click()
        wait_text(driver, NOTICE_SELECTOR, HOST_REFUSED_TEXT)
        assert HOST_REFUSED_TEXT in page_text(driver, NOTICE_SELECTOR)


def test_typed_host_survives_a_redraw(browser_name: str, driver: Any) -> None:
    with stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base, [])
        _open_settings_tab(driver)
        host = driver.find_element("css selector", HOST_INPUT_SELECTOR)
        host.clear()
        host.send_keys(TYPED_HOST)
        # The check button redraws the panel (a state change); the typed host must stay in the field.
        driver.find_element("css selector", CHECK_SELECTOR).click()
        wait_text(driver, STATUS_SELECTOR, "Answers:")
        assert (
            driver.find_element("css selector", HOST_INPUT_SELECTOR).get_attribute("value")
            == TYPED_HOST
        )


def test_failed_job_row_shows_reason(browser_name: str, driver: Any) -> None:
    routes = {
        "/jobs": {"id": FAILED_JOB_ID},
        f"/jobs/{FAILED_JOB_ID}": {"status": "failed", "output": {"error": "relay_offline"}},
    }
    with stub_core(routes) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base, [])
        _open_settings_tab(driver)
        driver.find_element("css selector", MODELHOST_STATUS_SELECTOR).click()
        wait_text(driver, MODELHOST_TEXT_SELECTOR, OFFLINE_JOB_TEXT)
        assert OFFLINE_JOB_TEXT in page_text(driver, MODELHOST_TEXT_SELECTOR)
