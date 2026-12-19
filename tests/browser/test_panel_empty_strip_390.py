"""Browser flow: at 390 px no error strip is drawn empty on the course card screen or the signed-out screen.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import deep_find, open_panel, panel_url, wait_for_signed_in_panel
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.waits import wait_until

PANEL_WIDTH = 390
WINDOW_HEIGHT = 800
WAIT_SECONDS = 10
# Stub core: no concept marks, and one course, so the Courses tab draws a course card.
STUB_COURSES = {
    "items": [{"id": 1, "title": "Algebra", "status": "ready", "version": 2, "concept_ids": []}],
    "limit": 5,
    "total": 1,
}
STUB_ROUTES = {"/concepts/marks": [], "/v1/courses": STUB_COURSES}
COURSE_CARD_SELECTOR = ".course-card"
# Every error paragraph on the page that has no text but still takes up height: the empty red strip.
EMPTY_STRIP_JS = """
const out = [];
for (const el of document.querySelectorAll('.error')) {
  const text = el.textContent.trim();
  const height = el.getBoundingClientRect().height;
  if (text === '' && height > 0) out.push({ height: height, cls: el.className });
}
return out;
"""


def _open_courses_tab(driver: Any, browser_name: str, base_url: str) -> None:
    """Sign the panel in against the stub core, open the Courses tab and wait for its course card."""
    open_panel(driver, browser_name)
    seed_session(driver, base_url)
    grant_host_permission(driver, base_url)
    driver.get(panel_url(browser_name))
    wait_for_signed_in_panel(driver, WAIT_SECONDS)
    driver.find_element("css selector", "nav.tabs wa-tab.tab-courses").click()
    wait_until(driver, WAIT_SECONDS, lambda d: deep_find(d, COURSE_CARD_SELECTOR) is not None)


def test_no_empty_error_strip_on_course_card_screen_at_390(browser_name: str, driver: Any) -> None:
    pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    with stub_core(STUB_ROUTES) as base_url:
        _open_courses_tab(driver, browser_name, base_url)
        empty_strips = driver.execute_script(EMPTY_STRIP_JS)
        assert empty_strips == [], f"empty error strip drawn on the course card screen: {empty_strips}"


def test_no_empty_error_strip_on_signed_out_screen_at_390(browser_name: str, driver: Any) -> None:
    pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    open_panel(driver, browser_name)
    empty_strips = driver.execute_script(EMPTY_STRIP_JS)
    assert empty_strips == [], f"empty error strip drawn on the signed-out screen: {empty_strips}"
