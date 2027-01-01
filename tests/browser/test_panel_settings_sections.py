"""Browser proof of the Settings home sections: named headings, their controls, and no exam control.

The settings home is one button per page, then a Reminder section and an About section, each with a
short line. The Settings tab holds no exam mode control. Runs once per browser (browser_name param, see
conftest.py). A missing browser, driver or selenium skips that case; nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, force_scheme, open_panel, panel_url
from browser.shots import save_shot, set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

TABS_SELECTOR = "nav.tabs"
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
SETTINGS_TAB_BODY_SELECTOR = ".settings-tab"
HOME_ROW_SELECTOR = "section.settings-home li.settings-row"
SECTION_SELECTOR = "section.settings-section"
EXAM_CONTROL_SELECTORS = ("wa-switch.exam-mode-switch", "button.open-exam-entry")

OPEN_MODELS_SCRIPT = (
    "document.querySelector('section.settings-home wa-button.open-models').click();"
)
# The settings home is one button per page, in this order (the transcripts button last, signed in), then the Reminder and About sections.
EXPECTED_HOME_BUTTONS = [
    "Connection",
    "Auto-scan sites",
    "Jokes",
    "Appearance",
    "Allowed sources",
    "Ignored words and topics",
    "Models",
    "Cloud models",
    "Use and limits",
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
        assert list(sections) == ["Reminder", "About"]
        for heading in ("Reminder", "About"):
            assert sections[heading]["line"].strip()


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


# Use and limits page: its home button, the fields and their saves, and the header line the limit changes.
OPEN_USAGE_SCRIPT = "document.querySelector('section.settings-home wa-button.open-usage').click();"
USAGE_PAGE_SELECTOR = "section.settings-usage"
LIMIT_FIELD_SELECTOR = "section.settings-usage .limit-input"
PARTS_FIELD_SELECTOR = "section.settings-usage .parts-input"
SAVE_LIMIT_SELECTOR = "section.settings-usage .save-limit"
SAVE_PARTS_SELECTOR = "section.settings-usage .save-parts"
USAGE_BACK_SELECTOR = "section.settings-usage .btn.back"
MONTH_USE_SELECTOR = ".panel-head .month-use"
OVER_LIMIT_MONTH_SELECTOR = ".panel-head .month-use.over"
MONTH_ROUTE = "/usage/month"
# $1.24 of input and output on a priced model (sonnet 5-6), the same rows as the header browser proof.
MONTH_ROWS = {
    "addon": [{"model": "claude-sonnet-5-6", "input_tokens": 500_000, "output_tokens": 24_000}]
}
USE_LINE = "$1.24 this month"
OVER_WORDS = "over your limit of $0.5"
USAGE_WIDTHS = (360, 1280)
PANEL_HEIGHT = 844
# Sets a field the way a person types into it, then lets the page redraw.
SET_FIELD_SCRIPT = """
const field = document.querySelector(arguments[0]);
field.value = arguments[1];
field.dispatchEvent(new Event('input'));
"""
CLICK_SCRIPT = "document.querySelector(arguments[0]).click();"
FIELD_VALUE_SCRIPT = "return document.querySelector(arguments[0])?.value ?? null;"
MONTH_TEXT_SCRIPT = "return document.querySelector(arguments[0])?.textContent.trim() ?? '';"


def _wait_for_selector(driver: Any, selector: str) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{selector}')"))


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
@pytest.mark.parametrize("width", USAGE_WIDTHS)
def test_usage_settings_page(browser_name: str, driver: Any, width: int, color_scheme: str) -> None:
    set_viewport(driver, width, PANEL_HEIGHT)
    force_scheme(driver, browser_name, color_scheme)
    with stub_core({MONTH_ROUTE: MONTH_ROWS}) as core_base:
        _open_signed_in_panel(driver, browser_name, core_base)
        _open_settings_tab(driver)
        driver.execute_script(OPEN_USAGE_SCRIPT)
        _wait_for_selector(driver, USAGE_PAGE_SELECTOR)
        # A limit below the month's use: the header line warns.
        driver.execute_script(SET_FIELD_SCRIPT, LIMIT_FIELD_SELECTOR, "0.5")
        driver.execute_script(CLICK_SCRIPT, SAVE_LIMIT_SELECTOR)
        _wait_for_selector(driver, OVER_LIMIT_MONTH_SELECTOR)
        over_text = driver.execute_script(MONTH_TEXT_SCRIPT, MONTH_USE_SELECTOR)
        assert OVER_WORDS in over_text, over_text
        save_shot(driver, f"usage-settings-over-{browser_name}-{width}-{color_scheme}")
        # Automatic parts: the value is kept on the page the person comes back to.
        driver.execute_script(SET_FIELD_SCRIPT, PARTS_FIELD_SELECTOR, "3")
        driver.execute_script(CLICK_SCRIPT, SAVE_PARTS_SELECTOR)
        # Clearing the limit removes the warning and the header shows the plain use.
        driver.execute_script(SET_FIELD_SCRIPT, LIMIT_FIELD_SELECTOR, "")
        driver.execute_script(CLICK_SCRIPT, SAVE_LIMIT_SELECTOR)
        webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
        webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS).until(
            lambda d: d.execute_script(
                f"return !document.querySelector('{OVER_LIMIT_MONTH_SELECTOR}')"
            )
        )
        assert driver.execute_script(MONTH_TEXT_SCRIPT, MONTH_USE_SELECTOR) == USE_LINE
        save_shot(driver, f"usage-settings-cleared-{browser_name}-{width}-{color_scheme}")
        # Back to the home, then the page again: the stored values show.
        driver.execute_script(CLICK_SCRIPT, USAGE_BACK_SELECTOR)
        _wait_for_selector(driver, HOME_ROW_SELECTOR)
        driver.execute_script(OPEN_USAGE_SCRIPT)
        _wait_for_selector(driver, USAGE_PAGE_SELECTOR)
        assert driver.execute_script(FIELD_VALUE_SCRIPT, LIMIT_FIELD_SELECTOR) == ""
        assert driver.execute_script(FIELD_VALUE_SCRIPT, PARTS_FIELD_SELECTOR) == "3"
