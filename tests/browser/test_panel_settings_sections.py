"""Browser proof of the Settings home sections: named headings, their controls, and no exam control.

The settings home is one button per page, then an About section. The Settings tab holds no
exam mode control. Runs once per browser (browser_name param, see conftest.py). A missing browser,
driver or selenium skips that case; nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

TABS_SELECTOR = "nav.tabs"
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
SETTINGS_TAB_BODY_SELECTOR = ".settings-tab"
HOME_ROW_SELECTOR = "section.settings-home li.settings-row"
SECTION_SELECTOR = "section.settings-section"
EXAM_CONTROL_SELECTORS = ("wa-switch.exam-mode-switch", "button.open-exam-entry")

OPEN_MODELS_SCRIPT = "document.querySelector('section.settings-home wa-button.open-models').click();"
# The settings home is one button per page, in this order (the transcripts button last, signed in), then the About section.
EXPECTED_HOME_BUTTONS = [
    "Connection",
    "Auto-scan sites",
    "Jokes",
    "Appearance",
    "Allowed sources",
    "Ignored words and topics",
    "Models",
    "Cloud models",
    "Transcripts",
]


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
    clicker = webdriver_support.WebDriverWait(
        driver, PANEL_WAIT_SECONDS, ignored_exceptions=(stale,)
    )
    clicker.until(lambda d: d.find_element("css selector", SETTINGS_TAB_SELECTOR).click() or True)
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(
        lambda d: d.execute_script(f"return !!document.querySelector('{HOME_ROW_SELECTOR}')")
    )


def _sections(driver: Any) -> dict[str, dict[str, Any]]:
    """Each section heading with its short line and the visible text of the controls under it."""
    script = """
        return [...document.querySelectorAll(arguments[0])].map((section) => ({
          heading: section.querySelector('h3')?.textContent ?? '',
          line: section.querySelector('p.settings-section-line')?.textContent ?? '',
          controls: [...section.querySelectorAll('li.settings-row wa-button, button')].map((b) => b.textContent.trim()),
        }));
    """
    rows = driver.execute_script(script, SECTION_SELECTOR)
    return {row["heading"]: row for row in rows}


def _home_button_labels(driver: Any) -> list[str]:
    script = "return [...document.querySelectorAll(arguments[0] + ' wa-button')].map((b) => b.textContent.trim());"
    return driver.execute_script(script, HOME_ROW_SELECTOR)


def test_sections_and_controls(browser_name: str, driver: Any) -> None:
    with stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base)
        _open_settings_tab(driver)
        assert _home_button_labels(driver) == EXPECTED_HOME_BUTTONS
        sections = _sections(driver)
        assert list(sections) == ["About"]
        assert sections["About"]["line"].strip()


def test_rows_have_no_second_box(browser_name: str, driver: Any) -> None:
    with stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base)
        _open_settings_tab(driver)
        borders = driver.execute_script(
            "return [...document.querySelectorAll(arguments[0] + ' wa-button')]"
            ".map((b) => getComputedStyle(b).borderTopWidth)",
            HOME_ROW_SELECTOR,
        )
        assert borders and set(borders) == {"0px"}, borders


def _engine_and_use_tops(driver: Any) -> list[float] | None:
    """Top edge of the engine select and of Use engine in the Local model block, or None before the block is drawn."""
    script = """
        const select = document.querySelector('select.modelhost-engine');
        const use = document.querySelector('button.modelhost-use');
        if (!select || !use) return null;
        return [select.getBoundingClientRect().top, use.getBoundingClientRect().top];
    """
    return driver.execute_script(script)


def test_use_engine_on_one_row(browser_name: str, driver: Any) -> None:
    with stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base)
        _open_settings_tab(driver)
        # The engine select and Use engine live on the Models page, not on the settings home.
        driver.execute_script(OPEN_MODELS_SCRIPT)
        webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        tops = wait.until(lambda d: _engine_and_use_tops(d))
        assert abs(tops[0] - tops[1]) <= 1, tops


def test_no_exam_controls_in_settings(browser_name: str, driver: Any) -> None:
    with stub_core({}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base)
        _open_settings_tab(driver)
        for selector in EXAM_CONTROL_SELECTORS:
            found = driver.execute_script(
                "return document.querySelectorAll(arguments[0] + ' ' + arguments[1]).length",
                SETTINGS_TAB_BODY_SELECTOR,
                selector,
            )
            assert found == 0, selector
