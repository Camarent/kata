"""Browser proof of the Settings home list and the Model field after a saved name.

The settings home is a list of buttons: no bullet markers. A saved model name shows in the Model
field after the panel reloads. Runs once per browser (browser_name param, see conftest.py). A missing
browser, driver or selenium skips that case; nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.fake_local_model import MODEL_NAME
from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.waits import page_text, wait_text

TABS_SELECTOR = "nav.tabs"
SETTINGS_TAB_SELECTOR = ".tab-settings"
HOME_LIST_SELECTOR = "section.settings-home ul"
HOME_ROW_SELECTOR = "section.settings-home li.settings-row"
MODEL_INPUT_SELECTOR = ".local-model-model-input"
SAVE_SELECTOR = ".local-model-save"
NOTICE_SELECTOR = ".local-model-notice"
NAME_SELECTOR = ".local-model-name"
ADDRESS_SELECTOR = ".local-model-address"


def _open_signed_in_panel(driver: Any, browser_name: str, core_base: str) -> None:
    """Load the panel, seed the signed-in session, grant the core origin, then open the panel."""
    open_panel(driver, browser_name)
    seed_session(driver, core_base)
    grant_host_permission(driver, core_base)
    driver.get(panel_url(browser_name))
    _wait_for_tabs(driver)


def _wait_for_tabs(driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))


def _open_settings_tab(driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    stale = pytest.importorskip("selenium.common.exceptions").StaleElementReferenceException
    # The panel can redraw right after its tabs appear; retry the click when it hits a detached node.
    clicker = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS, ignored_exceptions=(stale,))
    clicker.until(lambda d: d.find_element("css selector", SETTINGS_TAB_SELECTOR).click() or True)
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{HOME_ROW_SELECTOR}')"))


def _list_style_of(driver: Any, selector: str) -> str:
    return str(
        driver.execute_script(
            f"return getComputedStyle(document.querySelector('{selector}')).listStyleType"
        )
    )


def test_settings_home_list_has_no_bullets(browser_name: str, driver: Any) -> None:
    with stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base)
        _open_settings_tab(driver)
        assert _list_style_of(driver, HOME_LIST_SELECTOR) == "none"


def test_model_field_shows_saved_name_after_reload(browser_name: str, driver: Any) -> None:
    with stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base)
        _open_settings_tab(driver)
        driver.find_element("css selector", MODEL_INPUT_SELECTOR).send_keys(MODEL_NAME)
        driver.find_element("css selector", SAVE_SELECTOR).click()
        wait_text(driver, NOTICE_SELECTOR, "Saved.")
        assert f"Model: {MODEL_NAME}" in page_text(driver, NAME_SELECTOR)
        driver.refresh()
        _wait_for_tabs(driver)
        _open_settings_tab(driver)
        assert f"Model: {MODEL_NAME}" in page_text(driver, NAME_SELECTOR)
        assert "none chosen" not in page_text(driver, NAME_SELECTOR)
        assert page_text(driver, ADDRESS_SELECTOR)
