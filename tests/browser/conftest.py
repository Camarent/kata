"""Browser test harness: a static page server, and one selenium driver per browser.

The driver fixture is parametrized over firefox and chrome. A browser or driver binary that is
missing skips that case with a message; it never fails the run. Firefox and geckodriver come from
scripts/dev/install-browsers.sh (pinned); Chrome and chromedriver are looked up on PATH.
"""

from __future__ import annotations

import functools
import json
import os
import shutil
import subprocess
import tempfile
import threading
import urllib.request
from collections.abc import Generator, Iterator
from contextlib import ExitStack, contextmanager, suppress
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import which
from typing import Any

import pytest

TESTS_BROWSER = Path(__file__).resolve().parent
REPO = TESTS_BROWSER.parents[1]
# check-all.sh sets KATA_BROWSER_EXTENSION_DIST to a private copy of the built dist, so a concurrent
# extension rebuild cannot race these cases. Unset, the cases read the built dist itself.
EXTENSION_DIST = Path(os.environ.get("KATA_BROWSER_EXTENSION_DIST") or REPO / "extension" / "dist")
PAGES_DIR = TESTS_BROWSER / "pages"
INSTALL_SCRIPT = REPO / "scripts" / "dev" / "install-browsers.sh"
PRINT_DIR_TIMEOUT_SECONDS = 10
CDP_TIMEOUT_SECONDS = 20
# The path of the Chrome extension copy a case loaded: Chrome derives the extension id from the path,
# so panel_page.py reads it from this variable. The fixture sets it and removes it at teardown.
CHROME_LOADED_PATH_ENV = "KATA_BROWSER_CHROME_EXTENSION_PATH"
LOOPBACK_HOST_PATTERN = "http://127.0.0.1/*"
FIREFOX_GECKO_ID = "kata@kata.invalid"
# Fixed uuid for the Firefox extension origin: moz-extension://<uuid>/sidepanel.html is known.
FIREFOX_EXTENSION_UUID = "6f1c3d2e-8a4b-4c5d-9e7f-0a1b2c3d4e5f"
# Chrome creates its singleton socket under TMPDIR; unix socket paths are limited to 108 bytes, so a
# long TMPDIR (a scratch dir) makes Chrome exit at start. Chrome gets its own short temp dir here.
CHROME_TMP_ROOT = "/tmp"
BROWSER_NAMES = ["firefox", "chrome"]
# Firefox content-override value per colour scheme: 0 forces dark, 1 forces light.
FIREFOX_SCHEME_OVERRIDE = {"dark": 0, "light": 1}


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return


@pytest.fixture(params=BROWSER_NAMES)
def browser_name(request: pytest.FixtureRequest) -> str:
    """The browser this case runs in: one case per entry of BROWSER_NAMES."""
    name: str = request.param
    return name


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Mark each browser case with its engine (firefox or chrome) from its browser_name parameter.

    check-all.sh selects the engine jobs with -m, so each case needs its engine as a marker.
    """
    for item in items:
        callspec = getattr(item, "callspec", None)
        if callspec is None or "browser_name" not in callspec.params:
            continue
        item.add_marker(getattr(pytest.mark, callspec.params["browser_name"]))


@pytest.fixture
def color_scheme(request: pytest.FixtureRequest) -> str:
    """The prefers-color-scheme the driver forces: 'dark' unless a test parametrizes it indirectly."""
    scheme: str = getattr(request, "param", "dark")
    return scheme


@pytest.fixture
def page_server() -> Iterator[str]:
    """Serve tests/browser/pages on 127.0.0.1 port 0. Yields the base URL; stops it at teardown."""
    handler = functools.partial(_QuietHandler, directory=str(PAGES_DIR))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, name="browser-page-server", daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def _install_dir() -> Path:
    """The install directory printed by install-browsers.sh --print-dir (no network)."""
    result = subprocess.run(
        ["bash", str(INSTALL_SCRIPT), "--print-dir"],
        capture_output=True,
        text=True,
        check=True,
        timeout=PRINT_DIR_TIMEOUT_SECONDS,
    )
    return Path(result.stdout.strip())


def _firefox_binaries() -> tuple[Path, Path]:
    """Firefox and geckodriver from the pinned install; skip the case when either is missing."""
    base = _install_dir()
    firefox = base / "firefox" / "firefox"
    geckodriver = base / "geckodriver"
    for binary in (firefox, geckodriver):
        if not binary.is_file():
            pytest.skip(f"{binary} missing: run scripts/dev/install-browsers.sh")
    return firefox, geckodriver


def _chrome_binaries() -> tuple[Path, Path]:
    """Chrome and chromedriver from PATH; skip the case when either is missing."""
    chrome = which("google-chrome") or which("chromium") or which("chromium-browser")
    chromedriver = which("chromedriver")
    for name, found in (("chrome", chrome), ("chromedriver", chromedriver)):
        if found is None:
            pytest.skip(f"{name} not on PATH: install it, see scripts/dev/install-browsers.sh")
    assert chrome is not None and chromedriver is not None
    return Path(chrome), Path(chromedriver)


def _require_extension(browser: str) -> Path:
    """The built extension for one browser; fail (not skip) when it was not built."""
    path = EXTENSION_DIST / browser
    if not (path / "manifest.json").is_file():
        pytest.fail(f"{path} missing: build the extension first (npm run build in extension/)")
    return path


@pytest.fixture
def loopback_grant() -> bool:
    """Whether the Chrome driver's extension copy carries the 127.0.0.1 host permission. Tests override it.

    Firefox ignores it and loads the built manifest, so its results match the shipped build.
    """
    return True


@pytest.fixture
def granted_hosts() -> list[str]:
    """Host patterns the Chrome driver's extension copy grants when loopback_grant is True. Tests override it."""
    return [LOOPBACK_HOST_PATTERN]


def _extension_with_loopback_grant(
    source: Path, target: Path, grant: bool = True, hosts: list[str] | None = None
) -> Path:
    """Copy the built extension to target with 127.0.0.1 granted as a host permission.

    Headless Chrome never answers permissions.request, so the tests grant the loopback origin in the
    manifest copy instead (a match pattern ignores the port, so any stub port is covered). With grant
    False the copy drops the loopback pattern from the built manifest's host permissions: the negative
    control for the spike (the shipped build already lists it).
    """
    shutil.copytree(source, target)
    manifest_path = target / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    if grant:
        # hosts replaces the loopback grant (the Anthropic spike grants its own API host); [] grants nothing.
        manifest["host_permissions"] = [LOOPBACK_HOST_PATTERN] if hosts is None else hosts
    else:
        manifest["host_permissions"] = [
            host for host in manifest.get("host_permissions", []) if host != LOOPBACK_HOST_PATTERN
        ]
    manifest_path.write_text(json.dumps(manifest))
    return target


def _load_chrome_extension(driver: Any, path: Path) -> None:
    """Install the unpacked extension via the browser's CDP Extensions domain; fail on an error reply."""
    import websocket

    debugger = driver.capabilities["goog:chromeOptions"]["debuggerAddress"]
    with urllib.request.urlopen(
        f"http://{debugger}/json/version", timeout=CDP_TIMEOUT_SECONDS
    ) as resp:
        ws_url = json.load(resp)["webSocketDebuggerUrl"]
    conn = websocket.create_connection(ws_url, timeout=CDP_TIMEOUT_SECONDS)
    try:
        conn.send(
            json.dumps(
                {"id": 1, "method": "Extensions.loadUnpacked", "params": {"path": str(path)}}
            )
        )
        while True:
            reply = json.loads(conn.recv())
            if reply.get("id") == 1:
                break
    finally:
        conn.close()
    if "error" in reply:
        pytest.fail(f"Extensions.loadUnpacked {path} failed: {reply['error']}")


DEFAULT_COLOR_SCHEME = "dark"
SHARED_HOSTS = [LOOPBACK_HOST_PATTERN]
SHARED_BROWSERS_KEY = pytest.StashKey["_SharedBrowsers"]()


# Plain slotted classes, not dataclasses: @dataclass resolves string annotations through
# sys.modules[cls.__module__], which is None when tests/scripts/test_mode_coverage.py loads this
# file by path without registering it, so the import would fail there.
class _SharedBrowser:
    """One browser the xdist worker reuses across cases: its driver, the window size it started at,
    and the stack that quits it (one stack per browser, so a dead browser can be dropped alone)."""

    __slots__ = ("stack", "driver", "window_size")

    def __init__(self, stack: ExitStack, driver: Any, window_size: tuple[int, int]) -> None:
        self.stack = stack
        self.driver = driver
        self.window_size = window_size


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


def _shared_browsers(request: pytest.FixtureRequest) -> _SharedBrowsers:
    """The worker's shared browsers; created on first use, quit by a config cleanup at worker exit."""
    stash = request.config.stash
    if SHARED_BROWSERS_KEY not in stash:
        shared = _SharedBrowsers()
        stash[SHARED_BROWSERS_KEY] = shared
        request.config.add_cleanup(shared.close)
    return stash[SHARED_BROWSERS_KEY]


def _start_shared(browser_name: str, color_scheme: str) -> _SharedBrowser:
    """Start the default-settings browser for one engine and colour scheme; quit it again if its window size cannot be read."""
    stack = ExitStack()
    try:
        drv = stack.enter_context(_open_driver(browser_name, color_scheme, True, SHARED_HOSTS))
        size = drv.get_window_size()
    except BaseException:
        stack.close()
        raise
    return _SharedBrowser(stack, drv, (size["width"], size["height"]))


def _shared_browser(
    request: pytest.FixtureRequest, browser_name: str, color_scheme: str = DEFAULT_COLOR_SCHEME
) -> _SharedBrowser:
    """The worker's shared browser for one engine and colour scheme; started on first use.

    The scheme is part of the key because Firefox fixes it at browser start (a launch pref).
    """
    shared = _shared_browsers(request)
    key = (browser_name, color_scheme)
    if key not in shared.by_key:
        shared.by_key[key] = _start_shared(browser_name, color_scheme)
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
    with urllib.request.urlopen(
        f"http://{debugger}/json/list", timeout=CDP_TIMEOUT_SECONDS
    ) as resp:
        targets = json.load(resp)
    for target in targets:
        if str(target.get("url", "")).startswith(panel):
            with urllib.request.urlopen(
                f"http://{debugger}/json/close/{target['id']}", timeout=CDP_TIMEOUT_SECONDS
            ) as resp:
                resp.read()


def _reset_shared(shared: _SharedBrowser, browser_name: str) -> None:
    """Give a case a clean shared browser: one new tab, no cookies (Chrome: all; Firefox: current origin only), no extension storage, start window size, no side panel.

    CDP media emulation is per tab, so the new tab already drops it: no separate reset call.
    Firefox clears only cookies of the current (blank tab) origin: Firefox cases must not set page cookies.
    Cases must not write page-origin localStorage, sessionStorage or IndexedDB: only the panel origin is cleared.
    """
    drv = shared.driver
    old_handles = drv.window_handles
    drv.switch_to.new_window("tab")
    fresh_handle = drv.current_window_handle
    for handle in old_handles:
        drv.switch_to.window(handle)
        drv.close()
    drv.switch_to.window(fresh_handle)
    _close_side_panel(drv, browser_name)
    drv.set_window_size(*shared.window_size)
    if browser_name == "chrome":
        # delete_all_cookies sees only the cookies of the current page origin (a blank tab here), so the
        # Chrome reset clears every browser cookie over CDP instead.
        drv.execute_cdp_cmd("Network.clearBrowserCookies", {})
    else:
        drv.delete_all_cookies()
    _clear_extension_storage(drv, browser_name)


@pytest.fixture
def driver(
    request: pytest.FixtureRequest,
    browser_name: str,
    color_scheme: str,
    loopback_grant: bool,
    granted_hosts: list[str],
) -> Iterator[Any]:
    """A headless selenium driver with the built extension loaded. Reset or quit at teardown.

    A case with the default grant settings reuses its worker's browser for the engine and colour
    scheme, reset to a clean state first. A case that sets loopback_grant or granted_hosts gets its
    own browser, closed at teardown. Each fresh browser owns its state: a profile dir, a driver port
    (the driver service picks a free port per instance, port 0) and a temp dir, all removed at teardown.
    """
    if not _shareable(loopback_grant, granted_hosts):
        with _open_driver(browser_name, color_scheme, loopback_grant, granted_hosts) as drv:
            yield drv
        return
    from selenium.common.exceptions import WebDriverException
    from urllib3.exceptions import HTTPError

    try:
        shared = _shared_browser(request, browser_name, color_scheme)
        _reset_shared(shared, browser_name)
    except (WebDriverException, OSError, HTTPError):
        # A crashed or hung browser fails only this case: the next case starts a fresh shared browser.
        _discard_shared(request, browser_name, color_scheme)
        shared = _shared_browser(request, browser_name, color_scheme)
        _reset_shared(shared, browser_name)
    yield shared.driver


@contextmanager
def _open_driver(
    browser_name: str, color_scheme: str, loopback_grant: bool, granted_hosts: list[str]
) -> Generator[Any]:
    """Start one headless selenium driver with the built extension loaded; quit it when the block ends."""
    webdriver = pytest.importorskip("selenium.webdriver")
    if browser_name == "firefox":
        from selenium.webdriver.firefox.options import Options as FirefoxOptions
        from selenium.webdriver.firefox.service import Service as FirefoxService

        firefox, geckodriver = _firefox_binaries()
        extension = _require_extension("firefox")
        with tempfile.TemporaryDirectory(prefix="kata-ff-profile-") as profile:
            options = FirefoxOptions()
            options.binary_location = str(firefox)
            options.add_argument("-headless")
            # This case's own profile: geckodriver uses it, the TemporaryDirectory removes it.
            options.add_argument("-profile")
            options.add_argument(profile)
            options.set_preference(
                "extensions.webextensions.uuids",
                json.dumps({FIREFOX_GECKO_ID: FIREFOX_EXTENSION_UUID}),
            )
            # 0 = dark, 1 = light: every page this driver opens reports the scheme (see panel_page.py).
            options.set_preference(
                "layout.css.prefers-color-scheme.content-override",
                FIREFOX_SCHEME_OVERRIDE[color_scheme],
            )
            service = FirefoxService(executable_path=str(geckodriver), port=0)
            drv = webdriver.Firefox(service=service, options=options)
            try:
                # Firefox loads the built manifest: its default origins already cover loopback.
                drv.install_web_extension(str(extension), permanent=False)
                yield drv
            finally:
                drv.quit()
    else:
        from selenium.webdriver.chrome.options import Options as ChromeOptions
        from selenium.webdriver.chrome.service import Service as ChromeService

        chrome, chromedriver = _chrome_binaries()
        extension = _require_extension("chrome")
        # Chrome gets its own short temp dir under CHROME_TMP_ROOT; its user-data-dir is a child of it.
        with tempfile.TemporaryDirectory(dir=CHROME_TMP_ROOT) as chrome_tmp:
            options = ChromeOptions()
            options.binary_location = str(chrome)
            options.add_argument("--headless=new")
            options.add_argument(f"--user-data-dir={Path(chrome_tmp) / 'profile'}")
            # Branded Chrome 137+ ignores --load-extension; the extension is installed over CDP instead.
            options.add_argument("--enable-unsafe-extension-debugging")
            # The CDP websocket below comes from this test process; the debugger port is local only.
            options.add_argument("--remote-allow-origins=*")
            service = ChromeService(
                executable_path=str(chromedriver),
                port=0,
                env={**os.environ, "TMPDIR": chrome_tmp},
            )
            drv = webdriver.Chrome(service=service, options=options)
            try:
                granted = _extension_with_loopback_grant(
                    extension, Path(chrome_tmp) / "extension", loopback_grant, granted_hosts
                )
                _load_chrome_extension(drv, granted)
                # Save the outer value: a fresh case must not clear the shared browser's path.
                previous_path = os.environ.get(CHROME_LOADED_PATH_ENV)
                os.environ[CHROME_LOADED_PATH_ENV] = str(granted)
                try:
                    yield drv
                finally:
                    if previous_path is None:
                        os.environ.pop(CHROME_LOADED_PATH_ENV, None)
                    else:
                        os.environ[CHROME_LOADED_PATH_ENV] = previous_path
            finally:
                drv.quit()
