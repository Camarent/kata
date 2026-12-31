"""Shared helper for browser tests of the side panel page."""

from __future__ import annotations

import base64
import hashlib
import json
import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from browser.conftest import CHROME_LOADED_PATH_ENV, EXTENSION_DIST, FIREFOX_EXTENSION_UUID

PANEL_PATH = "/sidepanel.html"
# The sign-in form is the panel's first view with no session (the "signin" route in extension/src/sidepanel.ts).
PANEL_INPUT_SELECTOR = 'form.signin wa-input[name="baseUrl"]'
PANEL_WAIT_SECONDS = 10
# Characters of the body HTML that the open_panel timeout message keeps.
PANEL_STATE_HTML_CHARS = 500
# The signed-in panel draws twice: first the tab bar, then again with the connection detail once the link
# state arrives. Each draw replaces every node, so a tab found before the second draw goes stale.
SIGNED_IN_SETTLED_JS = (
    "return !!document.querySelector('nav.tabs') && !!document.querySelector('.conn-detail');"
)


def _chrome_extension_id(path: Path) -> str:
    """The id Chrome gives an unpacked extension: first 32 hex digits of a sha256, mapped to a-p.

    The digest is of the manifest `key` (DER public key) when the built manifest pins one, else of the
    unpacked path. Chrome derives the same id from the key as the build does (manifest.mjs chromeExtensionId).
    """
    manifest = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
    key = manifest.get("key")
    if key:
        digest = hashlib.sha256(base64.b64decode(key)).hexdigest()[:32]
    else:
        digest = hashlib.sha256(str(path).encode("utf-8")).hexdigest()[:32]
    return "".join(chr(ord("a") + int(digit, 16)) for digit in digest)


def panel_url(browser_name: str) -> str:
    if browser_name == "firefox":
        return f"moz-extension://{FIREFOX_EXTENSION_UUID}{PANEL_PATH}"
    loaded = Path(os.environ.get(CHROME_LOADED_PATH_ENV) or EXTENSION_DIST / "chrome")
    return f"chrome-extension://{_chrome_extension_id(loaded)}{PANEL_PATH}"


def _panel_page_state(driver: Any) -> str:
    """What the page shows, for the open_panel timeout message: URL, readyState and the start of the body."""
    from selenium.common.exceptions import WebDriverException

    try:
        url = driver.current_url
        ready_state = driver.execute_script("return document.readyState")
        body_html = driver.execute_script("return document.body ? document.body.outerHTML : ''")
    except WebDriverException as err:
        return f"page state could not be read: {err}"
    return f"url={url} readyState={ready_state} body={str(body_html)[:PANEL_STATE_HTML_CHARS]}"


def open_panel(driver: Any, browser_name: str) -> None:
    """Open the panel page; return once the sign-in code input exists.

    On timeout, raise selenium TimeoutException chained from the wait's error. Its message names the waited
    selector and the page state from _panel_page_state.
    """
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    from selenium.common.exceptions import TimeoutException

    driver.get(panel_url(browser_name))
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    try:
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{PANEL_INPUT_SELECTOR}')")
        )
    except TimeoutException as err:
        message = (
            f"panel did not show {PANEL_INPUT_SELECTOR} within {PANEL_WAIT_SECONDS}s; "
            f"{_panel_page_state(driver)}"
        )
        raise TimeoutException(message) from err


def wait_for_signed_in_panel(driver: Any, seconds: float = PANEL_WAIT_SECONDS) -> None:
    """Wait until the signed-in panel has drawn its tab bar and its connection detail (the last of the first draws)."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    webdriver_support.WebDriverWait(driver, seconds).until(
        lambda d: d.execute_script(SIGNED_IN_SETTLED_JS)
    )


# Opens the header menu (Focus mode and exam mode) when it is closed: its items are hidden until then.
# Module state in the panel keeps the menu open across a redraw, so a second call is a no-op.
OPEN_HEADER_MENU_JS = """
const toggle = document.querySelector('.panel-head .header-menu-toggle');
if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
return toggle !== null;
"""


def open_header_menu(driver: Any) -> None:
    """Open the header menu so its Focus mode and exam mode controls are shown; raise if the panel has no menu."""
    if not driver.execute_script(OPEN_HEADER_MENU_JS):
        raise AssertionError(
            "no header menu (.header-menu-toggle) on the panel; Focus or Exam mode is not given"
        )


# Walks the light DOM and every open shadow root, collecting elements that match the CSS selector
# passed as the first script argument. Runs through the driver's execute_script; no page gets the script.
_DEEP_COLLECT_JS = """
const css = arguments[0];
const found = [];
const pending = [document];
while (pending.length > 0) {
  const root = pending.shift();
  found.push(...root.querySelectorAll(css));
  for (const el of root.querySelectorAll("*")) {
    if (el.shadowRoot) pending.push(el.shadowRoot);
  }
}
"""
_DEEP_FIND_ALL_JS = _DEEP_COLLECT_JS + "return found;"
# Ids of the extension's shadow hosts: the overlay host (shadowHost.ts OVERLAY_HOST_ID) and the card host
# (cardHost.tsx CARD_HOST_ID). The pin and the card live in the card host's shadow root.
OVERLAY_HOST_SELECTOR = "#kata-overlay-host, #kata-card-host"


def deep_find_all(driver: Any, css: str) -> list[Any]:
    """Every element matching css, in the light DOM and inside open shadow roots.

    Firefox hides a shadow root made by a content script from page scripts, so when the page script
    finds nothing, the overlay host's root is searched through WebDriver (`shadow_root`) instead.
    """
    from selenium.common.exceptions import StaleElementReferenceException

    try:
        found = list(driver.execute_script(_DEEP_FIND_ALL_JS, css) or [])
    except StaleElementReferenceException:
        # A Preact re-render staled a match while Firefox cloned it: report none, the caller's wait polls again.
        return []
    if found:
        return found
    return _webdriver_find_all(driver, css)


def _webdriver_find_all(driver: Any, css: str) -> list[Any]:
    """Matches of css inside the overlay hosts' shadow roots, found through WebDriver (Firefox fallback)."""
    found: list[Any] = []
    for host in driver.find_elements("css selector", OVERLAY_HOST_SELECTOR):
        try:
            root = host.shadow_root
            found.extend(root.find_elements("css selector", css))
        except Exception:  # noqa: BLE001 - no shadow root yet, or a re-render made it stale: the caller's wait polls again
            continue
    return found


def deep_find(driver: Any, css: str) -> Any | None:
    """First element matching css, piercing open shadow roots, or None when there is none."""
    found = deep_find_all(driver, css)
    return found[0] if found else None


def deep_exists(driver: Any, css: str) -> bool:
    """True when an element matches css, in the light DOM or inside an open shadow root."""
    return deep_find(driver, css) is not None


def run_on_first_match(driver: Any, css: str, body_js: str, keep_js: str = "true") -> Any:
    """Run body_js on the first element matching css that keep_js accepts, in ONE execute_script call.

    The page script walks the light DOM and open shadow roots (_DEEP_COLLECT_JS). Inside body_js, `el` is the
    match; body_js must `return` a value. keep_js is a JS expression on `candidate`. Returns that value, or
    None when the page sees no match: the caller then falls back to WebDriver (Firefox content-script roots).
    A redraw that stales the match inside the page call also returns None, as deep_find_all does: the caller's
    wait polls again instead of an exception leaving the helper.
    Read-only callers without a WebDriver fallback (the sign-out confirm read) see the panel's own page, which
    Firefox does not hide behind a content-script shadow root, so the page call alone is the read.
    """
    from selenium.common.exceptions import StaleElementReferenceException

    script = (
        _DEEP_COLLECT_JS
        + f"const el = found.find((candidate) => {keep_js});\nif (!el) return null;\n{body_js}"
    )
    try:
        return driver.execute_script(script, css)
    except StaleElementReferenceException:
        return None


def _keep_any(element: Any) -> bool:
    return True


def _click_through_webdriver(
    driver: Any, css: str, keep: Callable[[Any], bool] = _keep_any
) -> bool:
    """Firefox fallback: click the first match keep accepts through WebDriver, finding it again on a stale match."""
    from selenium.common.exceptions import StaleElementReferenceException

    try:
        if not any(keep(element) for element in _webdriver_find_all(driver, css)):
            return False
    except StaleElementReferenceException:
        return False  # keep read a redrawn element: the caller's wait polls again
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    webdriver_support.WebDriverWait(
        driver, PANEL_WAIT_SECONDS, ignored_exceptions=(StaleElementReferenceException,)
    ).until(lambda d: _webdriver_click_first(d, css, keep))
    return True


def _webdriver_click_first(driver: Any, css: str, keep: Callable[[Any], bool]) -> bool:
    for element in _webdriver_find_all(driver, css):
        if keep(element):
            # A script click, as the page call makes: a WebDriver click refuses a pin outside the viewport.
            driver.execute_script("arguments[0].click()", element)
            return True
    return False


_CLICK_BODY_JS = "el.click();\nreturn true;"


def deep_click_collapsed_icon(driver: Any, css: str) -> bool:
    """Click the collapsed pin icon: the first match of css that is not in .pinwrap (content.ts).

    The page call finds and clicks in one step; the closed-root fallback goes through WebDriver. False when none.
    """

    def outside_pinwrap(element: Any) -> bool:
        return not driver.execute_script("return arguments[0].closest('.pinwrap')", element)

    if (
        run_on_first_match(driver, css, _CLICK_BODY_JS, "!candidate.closest('.pinwrap')")
        is not None
    ):
        return True
    return _click_through_webdriver(driver, css, outside_pinwrap)


def deep_click(
    driver: Any, css: str, keep_js: str = "true", keep: Callable[[Any], bool] = _keep_any
) -> bool:
    """Click the first element matching css (a script click); False when none matches.

    keep_js (a JS expression on `candidate`) and keep (the same rule on a WebDriver element) narrow the match
    in the page call and in the fallback.

    The page call finds and clicks in one step, so a redraw cannot stale the match in between. The
    Firefox fallback searches the overlay roots through WebDriver.
    """
    if run_on_first_match(driver, css, _CLICK_BODY_JS, keep_js) is not None:
        return True
    return _click_through_webdriver(driver, css, keep)


def click_retrying_stale(driver: Any, css: str) -> None:
    """Click the element matching css, finding it again while a panel redraw stales it.

    The signed-in panel redraws right after its tabs and settings rows appear; a node found before the
    redraw is detached. Waits up to PANEL_WAIT_SECONDS; raises TimeoutException when it never clicks.
    """
    from selenium.common.exceptions import StaleElementReferenceException

    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    webdriver_support.WebDriverWait(
        driver, PANEL_WAIT_SECONDS, ignored_exceptions=(StaleElementReferenceException,)
    ).until(lambda d: d.find_element("css selector", css).click() or True)


def force_scheme(driver: Any, browser_name: str, scheme: str) -> None:
    """Make the page report prefers-color-scheme: <scheme> (light or dark) for every page opened next.

    Firefox: the layout.css.prefers-color-scheme.content-override pref is set at launch by the driver
    fixture (conftest.py) from the same scheme; chrome context is refused by geckodriver, so it is not set from script.
    Chrome: CDP Emulation.setEmulatedMedia. Callers check matchMedia after opening the page.
    """
    if browser_name == "firefox":
        return
    driver.execute_cdp_cmd(
        "Emulation.setEmulatedMedia",
        {"features": [{"name": "prefers-color-scheme", "value": scheme}]},
    )


def page_matches_scheme(driver: Any, scheme: str) -> bool:
    """True when the current page's matchMedia reports prefers-color-scheme: <scheme>."""
    return bool(
        driver.execute_script(
            "return window.matchMedia(arguments[0]).matches", f"(prefers-color-scheme: {scheme})"
        )
    )


def new_tab_keeping_scheme(driver: Any, browser_name: str) -> None:
    """Open a new tab that reports the colour scheme of the current page.

    Chrome emulation is per tab, so the scheme read from the current page is forced again on the new tab.
    """
    scheme = "dark" if page_matches_scheme(driver, "dark") else "light"
    driver.switch_to.new_window("tab")
    force_scheme(driver, browser_name, scheme)
