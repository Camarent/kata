"""Browser proof of the sign-in and local model settings fixes: the sign-in field count and the failed status colour.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core, extension pages).
"""

from __future__ import annotations

import socket
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.waits import page_text, wait_text

LOOPBACK = "127.0.0.1"
# Storage key of the local model settings (extension/src/localModel.ts LOCAL_MODEL_KEY).
LOCAL_MODEL_KEY = "kata.localModel"
TABS_SELECTOR = "nav.tabs"
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
# The local model fields live on the Models page, opened from its settings home button (settingsHome.tsx).
MODELS_BUTTON_SELECTOR = "section.settings-home wa-button.open-models"
ADDRESS_SELECTOR = ".local-model-address"
STATUS_SELECTOR = ".local-model-status"
CHECK_SELECTOR = ".local-model-check"
SIGNIN_FIELD_SELECTOR = "form.signin wa-input"
# Sign-in shows one field, the Server URL (docs/design/extension-ui.md Journey 1; OIDC replaced the code fields).
SIGNIN_FIELD_COUNT = 1
# The failed status line carries the error colour class (panelCss STATUS_RULES_CSS `.local-model-status.err`).
ERROR_CLASS = "err"
OFFLINE_PROBE_TEXT = "Answers: no. local model server is offline"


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


def _open_settings_with_closed_model(
    driver: Any, browser_name: str, core_base: str, port: int
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    stale = pytest.importorskip("selenium.common.exceptions").StaleElementReferenceException
    open_panel(driver, browser_name)
    _seed_local_model(driver, port)
    seed_session(driver, core_base)
    grant_host_permission(driver, core_base)
    grant_host_permission(driver, f"http://{LOOPBACK}:{port}")
    driver.get(panel_url(browser_name))
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))
    clicker = webdriver_support.WebDriverWait(
        driver, PANEL_WAIT_SECONDS, ignored_exceptions=(stale,)
    )
    clicker.until(lambda d: d.find_element("css selector", SETTINGS_TAB_SELECTOR).click() or True)
    wait.until(
        lambda d: d.execute_script(f"return !!document.querySelector('{MODELS_BUTTON_SELECTOR}')")
    )
    clicker.until(lambda d: d.find_element("css selector", MODELS_BUTTON_SELECTOR).click() or True)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{ADDRESS_SELECTOR}')"))


def test_signin_form_has_one_field(browser_name: str, driver: Any) -> None:
    open_panel(driver, browser_name)
    count = driver.execute_script(
        f"return document.querySelectorAll('{SIGNIN_FIELD_SELECTOR}').length"
    )
    assert count == SIGNIN_FIELD_COUNT, count


def test_failed_local_model_status_has_error_class(browser_name: str, driver: Any) -> None:
    port = _closed_port()
    with stub_core({}) as core_base:
        _open_settings_with_closed_model(driver, browser_name, core_base, port)
        driver.find_element("css selector", CHECK_SELECTOR).click()
        wait_text(driver, STATUS_SELECTOR, OFFLINE_PROBE_TEXT)
        assert OFFLINE_PROBE_TEXT in page_text(driver, STATUS_SELECTOR)
        classes = driver.find_element("css selector", STATUS_SELECTOR).get_attribute("class") or ""
        assert ERROR_CLASS in classes.split(), classes
