"""The worker's shared browser: reuse for default cases, fresh browsers for fixed-setting cases, and the reset."""

from __future__ import annotations

import functools
import os
import sys
from collections.abc import Generator
from contextlib import ExitStack, contextmanager
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

from browser import shared_browser
from browser.panel_page import PANEL_INPUT_SELECTOR, open_panel
from browser.signed_in import seed_session

_HARNESS_PATH = Path(__file__).with_name("conftest.py")

STUB_BROWSER = "stub-browser"


def _harness() -> ModuleType:
    """The browser conftest as pytest registered it, so the worker's shared-browser stash is the one the driver fixture uses."""
    for module in list(sys.modules.values()):
        path = getattr(module, "__file__", None)
        if path is not None and Path(path).resolve() == _HARNESS_PATH.resolve():
            return module
    raise RuntimeError(f"browser conftest {_HARNESS_PATH} is not registered with pytest")


def _shared(
    request: pytest.FixtureRequest,
    browser_name: str,
    color_scheme: str = shared_browser.DEFAULT_COLOR_SCHEME,
) -> shared_browser._SharedBrowser:
    """The worker's shared browser for one engine and scheme, reset so the caller starts clean.

    An earlier case may have left its session or panel state in the shared browser; the driver fixture
    resets only at case start, so every hand-out resets here.
    """
    run_root: Path = request.getfixturevalue("browser_run_root")
    open_driver = functools.partial(_harness()._open_driver, run_root=run_root)
    shared = shared_browser._shared_browser(request, open_driver, browser_name, color_scheme)
    shared_browser._reset_shared(shared, browser_name)
    return shared


@pytest.mark.parametrize("browser_name", ["chrome"])
def test_default_case_reuses_worker_browser(
    request: pytest.FixtureRequest, browser_name: str, driver: Any
) -> None:
    # The driver fixture hands out the worker's shared browser: same Chrome session, not a new one.
    shared = _shared(request, browser_name)
    assert driver.session_id == shared.driver.session_id


@pytest.mark.parametrize("browser_name", ["chrome"])
@pytest.mark.parametrize("color_scheme", ["light"], indirect=True)
def test_fixed_color_scheme_case_shares_its_scheme_browser(
    request: pytest.FixtureRequest, browser_name: str, color_scheme: str, driver: Any
) -> None:
    # color_scheme is fixed at browser start, so the worker keeps one browser per scheme: this case gets
    # the light browser, not the default dark one.
    scheme_shared = _shared(request, browser_name, color_scheme)
    default_shared = _shared(request, browser_name)
    assert driver.session_id == scheme_shared.driver.session_id
    assert driver.session_id != default_shared.driver.session_id


@pytest.mark.parametrize("browser_name", ["chrome"])
def test_fresh_chrome_case_keeps_shared_extension_path(
    request: pytest.FixtureRequest, browser_name: str, browser_run_root: Path
) -> None:
    harness = _harness()
    shared = _shared(request, browser_name)
    loaded = os.environ[harness.CHROME_LOADED_PATH_ENV]
    # A fresh case (loopback grant off) loads its own copy and must restore the shared path at teardown.
    with harness._open_driver(browser_name, "dark", False, [], run_root=browser_run_root):
        assert os.environ[harness.CHROME_LOADED_PATH_ENV] != loaded
    assert os.environ[harness.CHROME_LOADED_PATH_ENV] == loaded
    # The shared browser's storage reset opens the panel of the loaded extension: the panel must still load.
    shared_browser._reset_shared(shared, browser_name)
    open_panel(shared.driver, browser_name)


@pytest.mark.parametrize("browser_name", ["chrome"])
def test_reset_clears_emulated_media(request: pytest.FixtureRequest, browser_name: str) -> None:
    shared = _shared(request, browser_name)
    query = "return window.matchMedia('(prefers-color-scheme: dark)').matches"
    shared.driver.execute_cdp_cmd(
        "Emulation.setEmulatedMedia",
        {"features": [{"name": "prefers-color-scheme", "value": "dark"}]},
    )
    assert shared.driver.execute_script(query) is True
    shared_browser._reset_shared(shared, browser_name)
    assert shared.driver.execute_script(query) is False


# The extension storage areas the reset must empty: local, sync and session.
STORAGE_AREAS = ["local", "sync", "session"]
PROBE_KEY = "kata_probe"
PROBE_COOKIE = "kata_probe"


def _storage_probe(driver: Any, area: str, value: str | None = None) -> str | None:
    """Write value to the panel's chrome.storage area when given, then read the probe key back (None if unset)."""
    return driver.execute_async_script(
        "const [area, key, value, done] = arguments;"
        "const api = typeof browser !== 'undefined' ? browser : chrome;"
        "const store = api.storage[area];"
        "const read = () => store.get(key).then((items) => items[key] ?? null);"
        "(value === null ? read() : store.set({[key]: value}).then(read))"
        ".then((found) => done(found), (err) => done(String(err)));",
        area,
        PROBE_KEY,
        value,
    )


@pytest.mark.parametrize("browser_name", ["chrome"])
def test_reset_clears_cookies_and_extension_storage(
    request: pytest.FixtureRequest, browser_name: str, page_server: str
) -> None:
    shared = _shared(request, browser_name)
    driver = shared.driver
    # get_cookie reads only the cookies of the current page origin, so each check opens that origin first.
    driver.get(f"{page_server}/sample.html")
    driver.add_cookie({"name": PROBE_COOKIE, "value": "set"})
    assert driver.get_cookie(PROBE_COOKIE) is not None
    open_panel(driver, browser_name)
    for area in STORAGE_AREAS:
        assert _storage_probe(driver, area, "set") == "set"
    shared_browser._reset_shared(shared, browser_name)
    driver.get(f"{page_server}/sample.html")
    assert driver.get_cookie(PROBE_COOKIE) is None
    open_panel(driver, browser_name)
    for area in STORAGE_AREAS:
        assert _storage_probe(driver, area) is None


@pytest.mark.parametrize("browser_name", ["chrome", "firefox"])
def test_failed_storage_clear_raises(
    request: pytest.FixtureRequest, browser_name: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A rejected clear reports its error string as the reply: the reset must raise, not pass silently.
    from selenium.common.exceptions import WebDriverException

    shared = _shared(request, browser_name)
    monkeypatch.setattr(shared.driver, "execute_async_script", lambda *args, **kwargs: "boom")
    with pytest.raises(WebDriverException, match="extension storage clear failed: boom"):
        shared_browser._reset_shared(shared, browser_name)


@pytest.mark.parametrize("browser_name", ["chrome", "firefox"])
def test_reset_clears_extension_storage(request: pytest.FixtureRequest, browser_name: str) -> None:
    # Firefox cookies are not checked here: its delete_all_cookies sees only the blank tab origin, so
    # the Firefox cookie scope is documented in _reset_shared rather than pinned by a page-origin cookie.
    shared = _shared(request, browser_name)
    driver = shared.driver
    open_panel(driver, browser_name)
    for area in STORAGE_AREAS:
        assert _storage_probe(driver, area, "set") == "set"
    shared_browser._reset_shared(shared, browser_name)
    open_panel(driver, browser_name)
    for area in STORAGE_AREAS:
        assert _storage_probe(driver, area) is None


@pytest.mark.parametrize("browser_name", ["chrome"])
def test_signed_in_case_leaves_no_session_for_the_next_hand_out(
    request: pytest.FixtureRequest, browser_name: str
) -> None:
    # A signed-in case seeds the session into the shared browser; the next hand-out must show the sign-in form.
    signed_in = _shared(request, browser_name)
    open_panel(signed_in.driver, browser_name)
    seed_session(signed_in.driver, "http://127.0.0.1:9")
    next_case = _shared(request, browser_name)
    open_panel(next_case.driver, browser_name)
    assert (
        next_case.driver.execute_script(
            f"return !!document.querySelector('{PANEL_INPUT_SELECTOR}')"
        )
        is True
    )


class _StubDriver:
    """Stands in for a Selenium driver: the pool only reads its window size."""

    def get_window_size(self) -> dict[str, int]:
        return {"width": 800, "height": 600}


@contextmanager
def _stub_open_driver(
    browser_name: str, color_scheme: str, loopback_grant: bool, granted_hosts: list[str]
) -> Generator[_StubDriver, None, None]:
    """Fake driver opener: yields a stub driver, starts no browser."""
    yield _StubDriver()


def _counted_shared(name: str, closes: list[str]) -> shared_browser._SharedBrowser:
    """A stub shared browser whose stack appends name to closes when it is quit."""
    stack = ExitStack()
    stack.callback(closes.append, name)
    return shared_browser._SharedBrowser(stack, _StubDriver(), (800, 600))


def test_discard_drops_started_shared_browser(request: pytest.FixtureRequest) -> None:
    request.addfinalizer(lambda: shared_browser._discard_shared(request, STUB_BROWSER))
    first = shared_browser._shared_browser(request, _stub_open_driver, STUB_BROWSER)
    shared_browser._discard_shared(request, STUB_BROWSER)
    key = (STUB_BROWSER, shared_browser.DEFAULT_COLOR_SCHEME)
    assert key not in shared_browser._shared_browsers(request).by_key
    second = shared_browser._shared_browser(request, _stub_open_driver, STUB_BROWSER)
    assert second is not first


def test_discard_without_stored_browser_returns_quietly(request: pytest.FixtureRequest) -> None:
    assert shared_browser._discard_shared(request, "stub-never-started") is None


def test_close_quits_every_stack_once_and_empties_pool() -> None:
    closes: list[str] = []
    pool = shared_browser._SharedBrowsers()
    pool.by_key[("stub-a", "dark")] = _counted_shared("a", closes)
    pool.by_key[("stub-b", "light")] = _counted_shared("b", closes)
    pool.close()
    assert sorted(closes) == ["a", "b"]
    assert pool.by_key == {}
