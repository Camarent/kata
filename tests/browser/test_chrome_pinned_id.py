"""Browser proof: real Chrome loads the built extension under the id pinned in docs/deployment.md.

The Chrome redirect URL in docs/deployment.md names the extension id that the manifest key pins.
This case opens the side panel in real Chrome and checks that the page address carries that same id.
Chrome only: the case parametrizes browser_name to "chrome", so the Firefox case is not collected.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

from browser.panel_page import (
    open_panel,
    panel_url,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

DEPLOYMENT_DOC = Path(__file__).resolve().parents[2] / "docs" / "deployment.md"
# The Chrome redirect URL is https://<32 letters a-p>.chromiumapp.org/ (Chrome extension id format).
CHROME_REDIRECT_RE = re.compile(r"https://([a-p]{32})\.chromiumapp\.org/")
PANEL_PATH = "/sidepanel.html"


def _doc_chrome_id() -> str:
    """The extension id named by the Chrome redirect URL in docs/deployment.md."""
    text = DEPLOYMENT_DOC.read_text(encoding="utf-8")
    match = CHROME_REDIRECT_RE.search(text)
    assert match is not None, "no Chrome redirect URL in docs/deployment.md"
    return match.group(1)


@pytest.mark.parametrize("browser_name", ["chrome"], ids=["chrome"])
def test_chrome_loads_extension_under_pinned_id(browser_name: str, driver: Any) -> None:
    # The driver fixture skips first when selenium is missing, so this import is reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    expected_url = f"chrome-extension://{_doc_chrome_id()}{PANEL_PATH}"
    # The panel address the browser helper builds must be the doc's id, or the sign-in redirect breaks.
    assert panel_url(browser_name) == expected_url

    with stub_core({}) as base_url:
        open_panel(driver, browser_name)
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        WebDriverWait(driver, 10).until(lambda d: d.current_url == expected_url)
        assert driver.current_url == expected_url
