"""Browser flow: the sign-in error strip is hidden while empty and shown once a message exists.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel

# The sign-in error paragraph (signin.tsx SignInForm); it stays in the DOM and is hidden by the .error:empty rule.
ERROR_SELECTOR = "form.signin p.error"
# Submits the sign-in form with an empty server URL: SignInForm then shows "Enter the server URL" without a network call.
SUBMIT_EMPTY_FORM_JS = "document.querySelector('form.signin').requestSubmit();"
ERROR_HEIGHT_JS = "const el = document.querySelector(arguments[0]); return el ? el.getBoundingClientRect().height : -1;"
ERROR_TEXT_JS = (
    "const el = document.querySelector(arguments[0]); return el ? el.textContent.trim() : '';"
)


def test_error_strip_hidden_while_empty(browser_name: str, driver: Any) -> None:
    pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)

    height = driver.execute_script(ERROR_HEIGHT_JS, ERROR_SELECTOR)
    assert height == 0, height


def test_error_strip_shown_with_message(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)

    driver.execute_script(SUBMIT_EMPTY_FORM_JS)
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(ERROR_TEXT_JS, ERROR_SELECTOR) != "")

    height = driver.execute_script(ERROR_HEIGHT_JS, ERROR_SELECTOR)
    assert height > 0, height
