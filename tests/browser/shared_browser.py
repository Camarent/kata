"""The xdist worker's shared browsers: one browser per engine and colour scheme, reset before each case.

conftest.py's driver fixture hands these out to default-settings cases. The driver opener is passed in
as a callable, so this module never imports conftest.
"""

from __future__ import annotations

import atexit
import json
import signal
import urllib.parse
import urllib.request
from collections.abc import Callable
from contextlib import AbstractContextManager, ExitStack, suppress
from types import FrameType
from typing import Any

import pytest

from browser.timing import timed

LOOPBACK_HOST_PATTERN = "http://127.0.0.1/*"
CDP_TIMEOUT_SECONDS = 20
DEFAULT_COLOR_SCHEME = "dark"
SHARED_HOSTS = [LOOPBACK_HOST_PATTERN]
SHARED_BROWSERS_KEY = pytest.StashKey["_SharedBrowsers"]()
# Signals that end a run early (a CI cancel, a closed terminal): the shared browsers must not outlive them.
CLOSE_SIGNALS = (signal.SIGTERM, signal.SIGHUP)
# Part of the WebDriverException message Firefox raises when a navigation lands on its error page.
FIREFOX_ERROR_PAGE = "about:neterror"

# Starts one driver for (browser_name, color_scheme, loopback_grant, granted_hosts); the driver quits when the context exits.
OpenDriver = Callable[[str, str, bool, list[str]], AbstractContextManager[Any]]


def cdp_http(debugger: str, path: str) -> bytes:
    """GET path on the browser's CDP HTTP endpoint and return the body bytes.

    debugger is the capabilities' debuggerAddress (host:port, no scheme); path starts with "/".
    Raises urllib.error.URLError or TimeoutError when the endpoint does not answer within CDP_TIMEOUT_SECONDS.
    """
    opener = urllib.request.build_opener()
    with opener.open(f"http://{debugger}{path}", timeout=CDP_TIMEOUT_SECONDS) as resp:
        body: bytes = resp.read()
    return body


# Plain slotted classes, not dataclasses: @dataclass resolves string annotations through
# sys.modules[cls.__module__], which is None when tests/scripts/test_mode_coverage.py loads conftest.py
# by path without registering it, so the import would fail there.
class _SharedBrowser:
    """One browser the xdist worker reuses across cases: its driver, the window size it started at,
    the stack that quits it (one stack per browser, so a dead browser can be dropped alone), and the
    http(s) origins its tabs were on since the last reset (their storage and cookies are cleared then)."""

    __slots__ = ("stack", "driver", "window_size", "origins")

    def __init__(self, stack: ExitStack, driver: Any, window_size: tuple[int, int]) -> None:
        self.stack = stack
        self.driver = driver
        self.window_size = window_size
        self.origins: set[str] = set()


class _SharedBrowsers:
    """The worker's shared browsers by (engine, colour scheme). close quits them when the worker's session ends."""

    __slots__ = ("by_key",)

    def __init__(self) -> None:
        self.by_key: dict[tuple[str, str], _SharedBrowser] = {}

    def close(self) -> None:
        for shared in list(self.by_key.values()):
            shared.stack.close()
        self.by_key.clear()


def _shareable(loopback_grant: bool, granted_hosts: list[str]) -> bool:
    """Whether a case may reuse the worker's shared browser.

    A case that overrides the loopback grant or the granted hosts keeps a fresh browser: those settings
    are fixed when the browser starts. The colour scheme is not one of them: the shared browser is kept
    per scheme (see _shared_browser), so a case with its own color_scheme still shares.
    """
    return loopback_grant and list(granted_hosts) == SHARED_HOSTS


def _signal_closer(
    shared: _SharedBrowsers, signum: int, previous: Any
) -> Callable[[int, FrameType | None], None]:
    """Handler that quits the shared browsers, runs the previous handler, then ends by the same signal."""

    def _on_signal(received: int, frame: FrameType | None) -> None:
        shared.close()
        if callable(previous):
            previous(received, frame)
        signal.signal(signum, signal.SIG_DFL)
        signal.raise_signal(signum)

    return _on_signal


def _close_on_exit_and_signals(shared: _SharedBrowsers) -> None:
    """Quit the shared browsers at interpreter exit and on CLOSE_SIGNALS, chaining the earlier handlers.

    A signal whose handler is SIG_IGN stays ignored. Must run in the main thread (signal.signal raises
    ValueError elsewhere).
    """
    atexit.register(shared.close)
    for signum in CLOSE_SIGNALS:
        previous = signal.getsignal(signum)
        if previous == signal.SIG_IGN:
            continue
        signal.signal(signum, _signal_closer(shared, signum, previous))


def close_shared_browsers(config: pytest.Config) -> None:
    """Quit the worker's shared browsers now, if any were started."""
    if SHARED_BROWSERS_KEY in config.stash:
        config.stash[SHARED_BROWSERS_KEY].close()


def _shared_browsers(request: pytest.FixtureRequest) -> _SharedBrowsers:
    """The worker's shared browsers; created on first use, quit by a config cleanup, an exit hook or a signal."""
    stash = request.config.stash
    if SHARED_BROWSERS_KEY not in stash:
        shared = _SharedBrowsers()
        stash[SHARED_BROWSERS_KEY] = shared
        request.config.add_cleanup(shared.close)
        _close_on_exit_and_signals(shared)
    return stash[SHARED_BROWSERS_KEY]


def _start_shared(browser_name: str, color_scheme: str, open_driver: OpenDriver) -> _SharedBrowser:
    """Start the default-settings browser for one engine and colour scheme; quit it again if its window size cannot be read."""
    stack = ExitStack()
    try:
        drv = stack.enter_context(open_driver(browser_name, color_scheme, True, SHARED_HOSTS))
        size = drv.get_window_size()
    except BaseException:
        stack.close()
        raise
    return _SharedBrowser(stack, drv, (size["width"], size["height"]))


def _shared_browser(
    request: pytest.FixtureRequest,
    open_driver: OpenDriver,
    browser_name: str,
    color_scheme: str = DEFAULT_COLOR_SCHEME,
) -> _SharedBrowser:
    """The worker's shared browser for one engine and colour scheme; started on first use.

    The scheme is part of the key because Firefox fixes it at browser start (a launch pref).
    """
    shared = _shared_browsers(request)
    key = (browser_name, color_scheme)
    if key not in shared.by_key:
        shared.by_key[key] = _start_shared(browser_name, color_scheme, open_driver)
    return shared.by_key[key]


def _discard_shared(
    request: pytest.FixtureRequest, browser_name: str, color_scheme: str = DEFAULT_COLOR_SCHEME
) -> None:
    """Drop the worker's shared browser for one engine and scheme after it failed (a crash or a dead session).

    The next case starts a fresh one. Quitting a dead browser can fail too; that is expected here.
    """
    from selenium.common.exceptions import WebDriverException
    from urllib3.exceptions import HTTPError

    # None when the start itself failed: nothing was stored, so the start error must surface unchanged.
    dead = _shared_browsers(request).by_key.pop((browser_name, color_scheme), None)
    if dead is None:
        return
    with suppress(WebDriverException, OSError, HTTPError):
        dead.stack.close()


def _clear_extension_storage(drv: Any, browser_name: str) -> None:
    """Empty chrome.storage local, sync and session (or browser.storage) and localStorage of the loaded extension panel."""
    from browser.panel_page import panel_url

    drv.get(panel_url(browser_name))
    reply = drv.execute_async_script(
        "const done = arguments[arguments.length - 1];"
        "const api = typeof browser !== 'undefined' ? browser : chrome;"
        "localStorage.clear();"
        "const session = api.storage.session;"
        "Promise.all([api.storage.local.clear(), api.storage.sync.clear(), session ? session.clear() : null])"
        ".then(() => done(true), (err) => done(String(err)));"
    )
    if reply is not True:
        from selenium.common.exceptions import WebDriverException

        raise WebDriverException(f"extension storage clear failed: {reply}")


def _close_side_panel(drv: Any, browser_name: str) -> None:
    """Close the extension side panel when a case opened it.

    Chrome's side panel is a DevTools target, not a window handle, so closing the tabs does not close it.
    An open panel stays a target of the browser and shrinks the window's content area, which leaks into
    the next case (panel target listed, wrong viewport). Firefox opens the panel as a window handle,
    already closed with the other tabs.
    """
    if browser_name != "chrome":
        return
    from browser.panel_page import panel_url

    panel = panel_url(browser_name)
    debugger = drv.capabilities["goog:chromeOptions"]["debuggerAddress"]
    targets = json.loads(cdp_http(debugger, "/json/list"))
    for target in targets:
        if str(target.get("url", "")).startswith(panel):
            cdp_http(debugger, f"/json/close/{target['id']}")


def _origin_of(url: str) -> str | None:
    """The scheme and host of an http(s) url (the origin of its page); None for any other url, such as about:blank."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return None
    return f"{parts.scheme}://{parts.netloc}"


_PAGE_STORAGE_SCRIPT = (
    "const done = arguments[arguments.length - 1];"
    "localStorage.clear();"
    "sessionStorage.clear();"
    "indexedDB.databases()"
    ".then((dbs) => Promise.all(dbs.map((db) => new Promise((ok, fail) => {"
    "  const req = indexedDB.deleteDatabase(db.name);"
    "  req.onsuccess = () => ok();"
    "  req.onerror = () => fail(req.error);"
    "}))))"
    ".then(() => done(true), (err) => done(String(err)));"
)


def _tab_origins(drv: Any, browser_name: str) -> set[str]:
    """The http(s) origins the current tab's session history holds, so a tab that navigated across origins keeps all of them.

    Chrome: the tab's CDP navigation history. Firefox has no history API over WebDriver, so it reads
    history.length and calls back() once per entry after the first: a url may repeat within the history,
    so the walk never stops on a repeat. The tab sits on its newest entry and the caller closes it right
    after, so the walk needs no forward(). An entry whose server has stopped loads Firefox's error page:
    the walk goes on past it (nothing left to clear there); any other error raises.
    """
    if browser_name == "chrome":
        entries = drv.execute_cdp_cmd("Page.getNavigationHistory", {})["entries"]
        urls = [str(entry.get("url", "")) for entry in entries]
    else:
        from selenium.common.exceptions import WebDriverException

        urls = [drv.current_url]
        for _ in range(int(drv.execute_script("return history.length")) - 1):
            try:
                drv.back()
            except WebDriverException as error:
                if FIREFOX_ERROR_PAGE not in str(error.msg):
                    raise
            urls.append(drv.current_url)
    return {origin for origin in map(_origin_of, urls) if origin is not None}


def _clear_page_origins(drv: Any, browser_name: str, origins: set[str]) -> None:
    """Empty localStorage, sessionStorage, IndexedDB and cookies of every tracked page origin.

    Chrome: one CDP clear per origin for local storage and IndexedDB, then every browser cookie over CDP
    (sessionStorage goes with the closed tabs). Firefox: open each origin, clear its three stores by
    script, and delete its cookies (delete_all_cookies sees only the current origin).
    """
    if browser_name == "chrome":
        for origin in sorted(origins):
            drv.execute_cdp_cmd(
                "Storage.clearDataForOrigin",
                {"origin": origin, "storageTypes": "local_storage,indexeddb"},
            )
        drv.execute_cdp_cmd("Network.clearBrowserCookies", {})
        return
    from selenium.common.exceptions import WebDriverException

    for origin in sorted(origins):
        try:
            drv.get(f"{origin}/")
        except WebDriverException:
            # A server stopped since the case (function-scoped page_server): nothing left to clear there.
            continue
        reply = drv.execute_async_script(_PAGE_STORAGE_SCRIPT)
        if reply is not True:
            raise WebDriverException(f"page storage clear failed for {origin}: {reply}")
        drv.delete_all_cookies()
    drv.delete_all_cookies()


def _reset_shared(shared: _SharedBrowser, browser_name: str) -> None:
    """Give a case a clean shared browser: one new tab, no cookies, no page-origin storage, no extension storage, start window size, no side panel.

    The origins each tab visited are read before those tabs close (see _tab_origins), so their storage and
    cookies are cleared too. CDP media emulation is per tab, so the new tab already drops it: no separate reset call.
    """
    drv = shared.driver
    old_handles = drv.window_handles
    with timed("new_tab"):
        drv.switch_to.new_window("tab")
        scratch_handle = drv.current_window_handle
    for handle in old_handles:
        drv.switch_to.window(handle)
        with timed("tab_origins"):
            shared.origins.update(_tab_origins(drv, browser_name))
        with timed("close_tabs"):
            drv.close()
    drv.switch_to.window(scratch_handle)
    with timed("close_side_panel"):
        _close_side_panel(drv, browser_name)
    with timed("clear_page_origins"):
        _clear_page_origins(drv, browser_name, shared.origins)
    shared.origins.clear()
    with timed("clear_extension_storage"):
        _clear_extension_storage(drv, browser_name)
    # The clearing navigations stay in the scratch tab, which closes here: a tab's session history would
    # otherwise reach the next reset's _tab_origins and load every origin again. The fresh tab opens on the
    # extension panel page (no http(s) origin in its history), as the case's seed_session expects.
    from browser.panel_page import panel_url

    with timed("new_tab"):
        drv.switch_to.new_window("tab")
        fresh_handle = drv.current_window_handle
        drv.get(panel_url(browser_name))
    drv.switch_to.window(scratch_handle)
    with timed("close_tabs"):
        drv.close()
    drv.switch_to.window(fresh_handle)
    with timed("set_window_size"):
        drv.set_window_size(*shared.window_size)
