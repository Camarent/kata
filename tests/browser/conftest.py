"""Browser test harness: a static page server, and one selenium driver per browser.

The driver fixture is parametrized over firefox and chrome. A browser or driver binary that is
missing skips that case with a message; it never fails the run. Firefox and geckodriver come from
scripts/dev/install-browsers.sh (pinned); Chrome and chromedriver are looked up on PATH.
The xdist worker's shared browsers live in shared_browser.py.
"""

from __future__ import annotations

import functools
import json
import os
import shutil
import signal
import subprocess
import tempfile
import threading
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import which
from typing import Any

import pytest

from browser.chrome_extension import _extension_with_loopback_grant, _load_chrome_extension
from browser.failure_artifacts import record_if_failed
from browser.profile_root import install_sigterm_cleanup, make_run_root, sweep_dead_roots
from browser.shared_browser import (
    LOOPBACK_HOST_PATTERN,
    _discard_shared,
    _reset_shared,
    _shared_browser,
    _shareable,
    close_shared_browsers,
)
from browser.timing import record_seconds, timed

TESTS_BROWSER = Path(__file__).resolve().parent
REPO = TESTS_BROWSER.parents[1]
# check-all.sh sets KATA_BROWSER_EXTENSION_DIST to a private copy of the built dist, so a concurrent
# extension rebuild cannot race these cases. Unset, the cases read the built dist itself.
EXTENSION_DIST = Path(os.environ.get("KATA_BROWSER_EXTENSION_DIST") or REPO / "extension" / "dist")
PAGES_DIR = TESTS_BROWSER / "pages"
# Screenshot, page source and console log of each failed driver case land here (git-ignored).
FAILURE_ARTIFACT_ROOT = TESTS_BROWSER.parent / "browser-failures"
INSTALL_SCRIPT = REPO / "scripts" / "dev" / "install-browsers.sh"
PRINT_DIR_TIMEOUT_SECONDS = 10
# The path of the Chrome extension copy a case loaded: Chrome derives the extension id from the path,
# so panel_page.py reads it from this variable. The fixture sets it and removes it at teardown.
CHROME_LOADED_PATH_ENV = "KATA_BROWSER_CHROME_EXTENSION_PATH"
FIREFOX_GECKO_ID = "kata@kata.invalid"
# Fixed uuid for the Firefox extension origin: moz-extension://<uuid>/sidepanel.html is known.
FIREFOX_EXTENSION_UUID = "6f1c3d2e-8a4b-4c5d-9e7f-0a1b2c3d4e5f"
# Every browser profile and Chrome temp dir lives under one per-run root (profile_root.py) in this base.
# Chrome creates its singleton socket under TMPDIR; unix socket paths are limited to 108 bytes, so a
# long TMPDIR (a scratch dir) makes Chrome exit at start. The base stays short for that reason.
RUN_ROOT_BASE = Path("/tmp")
BROWSER_NAMES = ["firefox", "chrome"]
# Firefox content-override value per colour scheme: 0 forces dark, 1 forces light.
FIREFOX_SCHEME_OVERRIDE = {"dark": 0, "light": 1}


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return


def pytest_configure(config: pytest.Config) -> None:
    """Register the core marker: strict markers reject a marker that is not registered."""
    config.addinivalue_line("markers", "core: a browser case of the core set, selected by hand")


@pytest.fixture(scope="session", autouse=True)
def browser_run_root(request: pytest.FixtureRequest) -> Iterator[Path]:
    """This run's root for browser profiles and temp dirs. Dead runs' roots are swept at start.

    A SIGTERM to this process removes the root too (install_sigterm_cleanup); teardown quits the
    shared browsers, whose profiles live in the root, then removes it and restores the previous SIGTERM handler.
    """
    sweep_dead_roots(RUN_ROOT_BASE)
    root = make_run_root(RUN_ROOT_BASE)
    previous = install_sigterm_cleanup(root)
    try:
        yield root
    finally:
        close_shared_browsers(request.config)
        signal.signal(signal.SIGTERM, previous if previous is not None else signal.SIG_DFL)
        shutil.rmtree(root, ignore_errors=True)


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


@pytest.fixture
def driver(
    request: pytest.FixtureRequest,
    browser_name: str,
    color_scheme: str,
    loopback_grant: bool,
    granted_hosts: list[str],
    browser_run_root: Path,
) -> Iterator[Any]:
    """A headless selenium driver with the built extension loaded. Reset or quit at teardown.

    A case with the default grant settings reuses its worker's browser for the engine and colour
    scheme, reset to a clean state first. A case that sets loopback_grant or granted_hosts gets its
    own browser, closed at teardown. Each fresh browser owns its state: a profile dir, a driver port
    (the driver service picks a free port per instance, port 0) and a temp dir, all removed at teardown.
    """
    open_driver = functools.partial(_open_driver, run_root=browser_run_root)
    if not _shareable(loopback_grant, granted_hosts):
        with open_driver(browser_name, color_scheme, loopback_grant, granted_hosts) as drv:
            yield drv
        return
    from selenium.common.exceptions import WebDriverException
    from urllib3.exceptions import HTTPError

    try:
        shared = _shared_browser(request, open_driver, browser_name, color_scheme)
        _reset_shared(shared, browser_name)
    except (WebDriverException, OSError, HTTPError):
        # A crashed or hung browser fails only this case: the next case starts a fresh shared browser.
        _discard_shared(request, browser_name, color_scheme)
        shared = _shared_browser(request, open_driver, browser_name, color_scheme)
        _reset_shared(shared, browser_name)
    yield shared.driver


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(
    item: pytest.Item, call: pytest.CallInfo[None]
) -> Generator[None, pytest.TestReport, pytest.TestReport]:
    """Save the browser artifacts of a failed driver case; the report passes through unchanged.

    Runs at the end of the call phase, before a shared driver is reset for the next case.
    """
    report = yield
    record_seconds(item.nodeid, report.when, report.duration)
    return record_if_failed(item, call, report, FAILURE_ARTIFACT_ROOT)


@contextmanager
def _open_driver(
    browser_name: str,
    color_scheme: str,
    loopback_grant: bool,
    granted_hosts: list[str],
    *,
    run_root: Path,
) -> Generator[Any]:
    """Start one headless selenium driver with the built extension loaded; quit it when the block ends."""
    pytest.importorskip("selenium.webdriver")
    if browser_name == "firefox":
        with _open_firefox(color_scheme, run_root) as drv:
            yield drv
    else:
        with _open_chrome(loopback_grant, granted_hosts, run_root) as drv:
            yield drv


@contextmanager
def _open_firefox(color_scheme: str, run_root: Path) -> Generator[Any]:
    """Start one headless Firefox driver with the built extension; quit it when the block ends.

    The profile is a temp dir under run_root, removed when the block ends.
    """
    from selenium import webdriver
    from selenium.webdriver.firefox.options import Options as FirefoxOptions
    from selenium.webdriver.firefox.service import Service as FirefoxService

    firefox, geckodriver = _firefox_binaries()
    extension = _require_extension("firefox")
    with tempfile.TemporaryDirectory(prefix="kata-ff-profile-", dir=run_root) as profile:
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
        drv: Any = None
        try:
            with timed("launch"):
                drv = webdriver.Firefox(service=service, options=options)
            # Firefox loads the built manifest: its default origins already cover loopback.
            drv.install_web_extension(str(extension), permanent=False)
            yield drv
        finally:
            # A failed launch record raises with the browser already started: still quit it.
            if drv is not None:
                with timed("quit"):
                    drv.quit()


@contextmanager
def _open_chrome(loopback_grant: bool, granted_hosts: list[str], run_root: Path) -> Generator[Any]:
    """Start one headless Chrome driver with the built extension copy; quit it when the block ends."""
    from selenium import webdriver
    from selenium.webdriver.chrome.options import Options as ChromeOptions
    from selenium.webdriver.chrome.service import Service as ChromeService

    chrome, chromedriver = _chrome_binaries()
    extension = _require_extension("chrome")
    # Chrome gets its own temp dir under run_root; its user-data-dir is a child of it.
    with tempfile.TemporaryDirectory(dir=run_root) as chrome_tmp:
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
        drv: Any = None
        try:
            with timed("launch"):
                drv = webdriver.Chrome(service=service, options=options)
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
            # As in _open_firefox: quit even when the launch record failed.
            if drv is not None:
                with timed("quit"):
                    drv.quit()
