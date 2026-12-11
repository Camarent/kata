"""Float card: the Open panel button opens the side panel in a real browser.

The built content.js runs on float.html as in test_float_overlay_fixes.py: the collapsed pin icon
(`.kata-float .pinhandle .pinbtn`, ui/card/pinView.tsx) opens the main card (`.card-main`), and its Open panel
button carries the `open-panel` class (extension/src/ui/card/cardMain.tsx). The panel is open when
the side panel page (panel_url) is listed: Firefox window handles, Chrome DevTools targets. Runs once
per browser (browser_name param, see conftest.py); nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
import urllib.request
from typing import Any

from browser.panel_page import deep_click, deep_exists, deep_find, panel_url

FLOAT_PATH = "/float.html"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
PIN_COLLAPSED_SELECTOR = ".kata-float[data-screen='pin-collapsed']"
COLLAPSED_ICON_SELECTOR = f"{PIN_COLLAPSED_SELECTOR} .pinhandle .pinbtn"
COLLAPSE_SELECTOR = ".kata-float .pinwrap .x"
CARD_SELECTOR = ".card-main"
OPEN_PANEL_SELECTOR = ".card-main .open-panel"
WAIT_SECONDS = 10
CDP_TIMEOUT_SECONDS = 10
VIEWPORT = (1280, 800)


def _panel_open(driver: Any, browser_name: str) -> bool:
    """True when the side panel page is one of the browser's open pages."""
    panel = panel_url(browser_name)
    if browser_name == "firefox":
        urls = []
        for handle in driver.window_handles:
            driver.switch_to.window(handle)
            urls.append(driver.current_url)
        return any(url.startswith(panel) for url in urls)
    debugger = driver.capabilities["goog:chromeOptions"]["debuggerAddress"]
    with urllib.request.urlopen(
        f"http://{debugger}/json/list", timeout=CDP_TIMEOUT_SECONDS
    ) as resp:
        targets = json.load(resp)
    return any(str(target.get("url", "")).startswith(panel) for target in targets)


def test_open_panel_click_opens_side_panel(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(*VIEWPORT)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    # The float starts expanded: collapse it so the icon opens the card, as test_float_overlay_fixes does.
    assert deep_click(driver, COLLAPSE_SELECTOR), f"collapse control not found: {COLLAPSE_SELECTOR}"
    wait.until(lambda d: deep_exists(d, PIN_COLLAPSED_SELECTOR))
    # The collapsed icon sits in .pinhandle; the expanded mascot is also a .pinbtn but lives in .pinwrap.
    collapsed_icon = deep_find(driver, COLLAPSED_ICON_SELECTOR)
    assert collapsed_icon is not None, f"collapsed icon not found: {COLLAPSED_ICON_SELECTOR}"
    collapsed_icon.click()
    wait.until(lambda d: deep_exists(d, CARD_SELECTOR))
    assert deep_exists(driver, OPEN_PANEL_SELECTOR), f"no Open panel button: {OPEN_PANEL_SELECTOR}"

    assert deep_click(driver, OPEN_PANEL_SELECTOR), (
        f"Open panel button not clickable: {OPEN_PANEL_SELECTOR}"
    )
    wait.until(lambda d: _panel_open(d, browser_name))
