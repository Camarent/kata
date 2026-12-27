"""Browser proof: the exam controls show on the Scan tab only, so other tabs keep the space above the tab bar.

The exam mode switch (wa-switch.exam-mode-switch) sits in the panel header. On the Courses tab it must be absent,
and the tab bar must start no lower than on the Scan tab. On the Scan tab the switch must exist. Runs once per
browser (browser_name param, see conftest.py). A missing browser, driver or selenium skips that case; nothing here
reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

LESSON_PATH = "/lesson.html"
NARROW_WIDTH = 390
NARROW_HEIGHT = 844
ACTIVE_TAB_SELECTOR = "nav.tabs wa-tab[aria-current]"
EXAM_SWITCH_SELECTOR = "wa-switch.exam-mode-switch"
SCAN_TAB_SELECTOR = "nav.tabs wa-tab.tab-scan"
COURSES_TAB_SELECTOR = "nav.tabs wa-tab.tab-courses"
TAB_BAR_SELECTOR = "nav.tabs"
# Scripts: the count of exam switches on the page, and the top of the tab bar in px.
EXAM_SWITCH_COUNT_SCRIPT = "return document.querySelectorAll(arguments[0]).length;"
TAB_BAR_TOP_SCRIPT = "return document.querySelector(arguments[0]).getBoundingClientRect().top;"


def _open_connected_panel(driver: Any, browser_name: str, page_server: str) -> None:
    """Opens the connected panel at 390 px; returns once the active tab has rendered."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, NARROW_WIDTH, NARROW_HEIGHT)
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    open_panel(driver, browser_name)
    # The panel opens in a window of its own: size its viewport again, firefox keeps a narrower one.
    set_viewport(driver, NARROW_WIDTH, NARROW_HEIGHT)
    with stub_core({}) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{ACTIVE_TAB_SELECTOR}')")
        )


def _select_tab(driver: Any, tab_selector: str) -> None:
    """Clicks a tab and returns once the panel has re-rendered with it as the active tab."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    driver.execute_script("document.querySelector(arguments[0]).click();", tab_selector)
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(
        lambda d: d.execute_script(
            "const active = document.querySelector(arguments[0]);"
            " return !!active && active.matches(arguments[1]);",
            ACTIVE_TAB_SELECTOR,
            tab_selector,
        )
    )


def test_exam_controls_only_on_scan_tab(
    browser_name: str, driver: Any, page_server: str
) -> None:
    _open_connected_panel(driver, browser_name, page_server)
    _select_tab(driver, SCAN_TAB_SELECTOR)
    scan_top = driver.execute_script(TAB_BAR_TOP_SCRIPT, TAB_BAR_SELECTOR)
    scan_switches = driver.execute_script(EXAM_SWITCH_COUNT_SCRIPT, EXAM_SWITCH_SELECTOR)
    assert scan_switches == 1, scan_switches

    _select_tab(driver, COURSES_TAB_SELECTOR)
    courses_top = driver.execute_script(TAB_BAR_TOP_SCRIPT, TAB_BAR_SELECTOR)
    courses_switches = driver.execute_script(EXAM_SWITCH_COUNT_SCRIPT, EXAM_SWITCH_SELECTOR)
    assert courses_switches == 0, courses_switches
    assert courses_top <= scan_top, (courses_top, scan_top)
