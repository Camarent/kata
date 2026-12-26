"""The shared browser's reset clears cookies, localStorage, sessionStorage and IndexedDB of the page origins a case used."""

from __future__ import annotations

import functools
import threading
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from browser import shared_browser
from browser.conftest import PAGES_DIR
from browser.panel_page import panel_url

PROBE = "kata_probe"
# Same server and port as page_server, another origin: localhost is not 127.0.0.1.
LOCALHOST_HOST = "localhost"

_WRITE_INDEXED_DB = (
    "const done = arguments[arguments.length - 1];"
    "const req = indexedDB.open(arguments[0], 1);"
    "req.onupgradeneeded = () => req.result.createObjectStore('kv');"
    "req.onsuccess = () => { req.result.close(); done(true); };"
    "req.onerror = () => done(String(req.error));"
)
_LIST_INDEXED_DB = (
    "const done = arguments[arguments.length - 1];"
    "indexedDB.databases().then((dbs) => done(dbs.map((db) => db.name)), (err) => done(String(err)));"
)


def _reset_case_shared(request: pytest.FixtureRequest, browser_name: str) -> None:
    shared = shared_browser._shared_browsers(request).by_key[
        (browser_name, shared_browser.DEFAULT_COLOR_SCHEME)
    ]
    shared_browser._reset_shared(shared, browser_name)


def _write_page_state(driver: Any, name: str) -> None:
    driver.add_cookie({"name": name, "value": "set"})
    driver.execute_script(
        "localStorage.setItem(arguments[0], 'set'); sessionStorage.setItem(arguments[0], 'set');",
        name,
    )
    driver.execute_async_script(_WRITE_INDEXED_DB, name)


def _assert_page_state_empty(driver: Any, name: str) -> None:
    assert driver.get_cookie(name) is None
    assert driver.execute_script("return localStorage.getItem(arguments[0]);", name) is None
    assert driver.execute_script("return sessionStorage.getItem(arguments[0]);", name) is None
    assert driver.execute_async_script(_LIST_INDEXED_DB) == []


@pytest.mark.parametrize("browser_name", ["chrome", "firefox"])
def test_reset_clears_page_origin_cookie_and_web_storage(
    request: pytest.FixtureRequest, browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture resets the worker's shared browser first; the case then writes page-origin state.
    driver.get(f"{page_server}/sample.html")
    _write_page_state(driver, PROBE)
    assert driver.get_cookie(PROBE) is not None

    _reset_case_shared(request, browser_name)

    driver.get(f"{page_server}/sample.html")
    _assert_page_state_empty(driver, PROBE)


@pytest.mark.parametrize("browser_name", ["chrome", "firefox"])
def test_reset_clears_every_origin_a_tab_navigated_through(
    request: pytest.FixtureRequest, browser_name: str, driver: Any, page_server: str
) -> None:
    first_origin = page_server
    port = urllib.parse.urlsplit(page_server).port
    second_origin = f"http://{LOCALHOST_HOST}:{port}"
    driver.get(f"{first_origin}/sample.html")
    _write_page_state(driver, PROBE)
    driver.get(f"{second_origin}/sample.html")
    _write_page_state(driver, PROBE)

    _reset_case_shared(request, browser_name)

    driver.get(f"{first_origin}/sample.html")
    _assert_page_state_empty(driver, PROBE)
    driver.get(f"{second_origin}/sample.html")
    _assert_page_state_empty(driver, PROBE)


@pytest.mark.parametrize("browser_name", ["chrome", "firefox"])
def test_reset_clears_origin_left_before_a_repeated_url(
    request: pytest.FixtureRequest, browser_name: str, driver: Any, page_server: str
) -> None:
    # History: localhost/sample -> 127.0.0.1/sample -> 127.0.0.1/sample?t -> 127.0.0.1/sample.
    # The repeated 127.0.0.1/sample entry must not stop the walk before the localhost entry.
    first_origin = page_server
    port = urllib.parse.urlsplit(page_server).port
    second_origin = f"http://{LOCALHOST_HOST}:{port}"
    driver.get(f"{second_origin}/sample.html")
    _write_page_state(driver, PROBE)
    driver.get(f"{first_origin}/sample.html")
    _write_page_state(driver, PROBE)
    driver.get(f"{first_origin}/sample.html?t=1")
    driver.get(f"{first_origin}/sample.html")

    _reset_case_shared(request, browser_name)

    driver.get(f"{second_origin}/sample.html")
    _assert_page_state_empty(driver, PROBE)
    driver.get(f"{first_origin}/sample.html")
    _assert_page_state_empty(driver, PROBE)


@pytest.mark.parametrize("browser_name", ["chrome", "firefox"])
def test_reset_hands_case_one_tab_with_no_origin_history(
    request: pytest.FixtureRequest, browser_name: str, driver: Any, page_server: str
) -> None:
    driver.get(f"{page_server}/sample.html")

    _reset_case_shared(request, browser_name)

    assert len(driver.window_handles) == 1
    # The fresh tab opens on the extension panel page: its entries hold no http(s) origin to revisit.
    assert shared_browser._tab_origins(driver, browser_name) == set()


@pytest.mark.parametrize("browser_name", ["chrome", "firefox"])
def test_reset_hands_case_extension_panel_tab_with_no_origin_history(
    request: pytest.FixtureRequest, browser_name: str, driver: Any, page_server: str
) -> None:
    driver.get(f"{page_server}/sample.html")

    _reset_case_shared(request, browser_name)

    assert driver.current_url.startswith(panel_url(browser_name))
    assert shared_browser._tab_origins(driver, browser_name) == set()


@pytest.mark.parametrize("browser_name", ["firefox"])
def test_firefox_reset_loads_only_origins_the_case_visited(
    request: pytest.FixtureRequest,
    browser_name: str,
    driver: Any,
    page_server: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first_origin = page_server
    port = urllib.parse.urlsplit(page_server).port
    second_origin = f"http://{LOCALHOST_HOST}:{port}"
    driver.get(f"{first_origin}/sample.html")
    _reset_case_shared(request, browser_name)
    driver.get(f"{second_origin}/sample.html")
    loaded: list[str] = []
    real_get = driver.get

    def recording_get(url: str) -> None:
        loaded.append(url)
        real_get(url)

    monkeypatch.setattr(driver, "get", recording_get)

    _reset_case_shared(request, browser_name)

    assert any(url.startswith(second_origin) for url in loaded)
    assert not any(url.startswith(first_origin) for url in loaded)


class _UncachedHandler(SimpleHTTPRequestHandler):
    """Forbids caching, so going back to a served page asks the server again."""

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


@pytest.mark.parametrize("browser_name", ["chrome", "firefox"])
def test_reset_walks_past_history_of_a_stopped_server(
    request: pytest.FixtureRequest, browser_name: str, driver: Any, page_server: str
) -> None:
    # A function-scoped page_server is gone by the time the next case resets the tab that used it.
    handler = functools.partial(_UncachedHandler, directory=str(PAGES_DIR))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as stopped:
        thread = threading.Thread(target=stopped.serve_forever)
        thread.start()
        try:
            driver.get(f"http://127.0.0.1:{stopped.server_address[1]}/sample.html")
        finally:
            stopped.shutdown()
            thread.join()
    driver.get(f"{page_server}/sample.html")
    _write_page_state(driver, PROBE)

    _reset_case_shared(request, browser_name)

    assert len(driver.window_handles) == 1
    driver.get(f"{page_server}/sample.html")
    _assert_page_state_empty(driver, PROBE)
