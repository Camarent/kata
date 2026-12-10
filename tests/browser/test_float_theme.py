"""Floating pin and menu follow the plugin theme setting, not the page's colour scheme.

The plugin theme (kata.theme in chrome.storage.local, SETTINGS_KEYS.theme) is written from the panel
page before float.html loads. The pin's pill (`.pinwrap`) and the open menu (`.kata-popover`) both
take their background from the overlay tokens, so their computed background shows which theme won.
The page colour scheme is forced with the color_scheme fixture: the plugin setting must win over it.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import deep_exists, deep_find, open_panel

FLOAT_PATH = "/float.html"
WAIT_SECONDS = 10
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
MENU_OPEN_SELECTOR = ".kata-float button[aria-haspopup='menu']"
MENU_SELECTOR = ".kata-float .kata-popover"
PILL_SELECTOR = ".kata-float .pinwrap"
# Storage key of the plugin theme (extension/src/settingsStore.ts SETTINGS_KEYS.theme).
THEME_KEY = "kata.theme"
# Computed backgrounds of the two themes: --color-bg in the light and the dark token set.
LIGHT_BG = "rgb(255, 255, 255)"
DARK_BG = "rgb(21, 24, 28)"

SEED_STORAGE_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.set({ [arguments[0]]: arguments[1] })
  .then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
BACKGROUND_SCRIPT = "return getComputedStyle(arguments[0]).backgroundColor;"
# Clicks the first element matching the selector, in the light DOM or an open shadow root.
CLICK_SCRIPT = "arguments[0].click();"


def _click_when_present(driver: Any, selector: str) -> bool:
    element = deep_find(driver, selector)
    if element is None:
        return False
    driver.execute_script(CLICK_SCRIPT, element)
    return True


def _background(driver: Any, selector: str) -> str:
    return driver.execute_script(BACKGROUND_SCRIPT, deep_find(driver, selector))


def _float_backgrounds(driver: Any, page_server: str, browser_name: str, plugin_theme: str) -> tuple[str, str]:
    """Open the float with the plugin theme set; return the pill's and the open menu's background."""
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    result = driver.execute_async_script(SEED_STORAGE_SCRIPT, THEME_KEY, plugin_theme)
    assert result == {"ok": True}, f"could not write the plugin theme: {result}"
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    pill = _background(driver, PILL_SELECTOR)
    wait.until(lambda d: _click_when_present(d, MENU_OPEN_SELECTOR))
    wait.until(lambda d: deep_exists(d, MENU_SELECTOR))
    return pill, _background(driver, MENU_SELECTOR)


@pytest.mark.parametrize("color_scheme", ["light"], indirect=True)
def test_dark_plugin_light_page_float_is_dark(
    driver: Any, page_server: str, browser_name: str, color_scheme: str
) -> None:
    pill, menu = _float_backgrounds(driver, page_server, browser_name, "dark")
    assert pill == DARK_BG, f"pill background {pill} on a light page with the dark plugin theme"
    assert menu == DARK_BG, f"menu background {menu} on a light page with the dark plugin theme"


@pytest.mark.parametrize("color_scheme", ["dark"], indirect=True)
def test_light_plugin_dark_page_float_is_light(
    driver: Any, page_server: str, browser_name: str, color_scheme: str
) -> None:
    pill, menu = _float_backgrounds(driver, page_server, browser_name, "light")
    assert pill == LIGHT_BG, f"pill background {pill} on a dark page with the light plugin theme"
    assert menu == LIGHT_BG, f"menu background {menu} on a dark page with the light plugin theme"
