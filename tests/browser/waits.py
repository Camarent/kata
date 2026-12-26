"""Shared page-text reads and explicit waits for the browser panel tests."""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS


def page_text(driver: Any, selector: str) -> str:
    # Read in the page, not through a WebElement: the panel redraws the section, which makes a held element stale.
    return str(
        driver.execute_script(
            f"return (document.querySelector('{selector}') || {{}}).textContent || ''"
        )
    )


def wait_text(driver: Any, selector: str, expected: str) -> None:
    # Selenium is an optional extra (requirements-browser.txt): imported here, as open_panel does, so
    # collecting this module never needs it. The driver fixture skips first when it is missing.
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda _d: expected in page_text(driver, selector))


def wait_until(driver: Any, seconds: float, condition: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    webdriver_support.WebDriverWait(driver, seconds).until(condition)
